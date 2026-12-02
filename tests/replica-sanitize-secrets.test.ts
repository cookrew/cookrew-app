// SECRETS A REPLICA MISSED (audit 2026-12-02): tokenized autocomplete, payment selects, hidden updates, CSRF metas.
// shared/replica-sanitize.ts with the controls index the Mac builds from the same stream (main/replica/replica-controls.ts).
import { describe, expect, it } from 'vitest'
import { ReplicaControls } from '../src/main/replica/replica-controls'
import { ReplicaSession } from '../src/main/replica/replica-session'
import { isSecretControl, maskTree, sanitizeRecordedEvent, SECRET_AUTOCOMPLETE, type RecorderEvent, type RecorderNode } from '../src/shared/replica-sanitize'
import { realChoices } from './support/replica-no-choice'

const el = (tagName: string, attributes: Record<string, string | boolean>, id?: number, childNodes?: RecorderNode[]): RecorderNode => ({
  type: 2,
  tagName,
  attributes,
  ...(id === undefined ? {} : { id }),
  ...(childNodes === undefined ? {} : { childNodes })
})
const text = (textContent: string, id?: number): RecorderNode => ({ type: 3, textContent, ...(id === undefined ? {} : { id }) }) as RecorderNode

/** Sanitize a run of events the way the session does: index first, then mask. */
function run(events: RecorderEvent[]): RecorderEvent[] {
  const controls = new ReplicaControls()
  return events.map((event) => {
    controls.update(event)
    return sanitizeRecordedEvent(event, controls.lookup)
  })
}

const snapshot = (node: RecorderNode): RecorderEvent => ({ type: 2, data: { node, initialOffset: { top: 0, left: 0 } } })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })
const input = (id: number, value: string): RecorderEvent => ({ type: 3, data: { source: 5, id, text: value, isChecked: false } })

describe('autocomplete is a list of tokens', () => {
  it('a section, a billing or shipping hint, or a webauthn flag before the field name does not hide a secret', () => {
    for (const autocomplete of [
      'section-pay cc-number',
      'billing cc-csc',
      'shipping cc-exp',
      'section-a billing cc-exp-month',
      'cc-exp-year',
      'cc-name',
      'cc-type',
      'section-login one-time-code',
      'username current-password webauthn',
      'new-password',
      'CC-NUMBER',
      'section-x\tcc-number',
      ' one-time-code '
    ]) {
      expect(isSecretControl(el('input', { autocomplete })), autocomplete).toBe(true)
      expect(isSecretControl(el('textarea', { autocomplete })), autocomplete).toBe(true)
      expect(new RegExp(SECRET_AUTOCOMPLETE.source, 'i').test(autocomplete), autocomplete).toBe(true)
    }
  })

  it('ordinary fields stay ordinary, and a section merely named like a field is not one', () => {
    for (const autocomplete of ['username', 'email', 'off', 'on', 'section-cc-number', 'billing street-address', 'one-time-codes', 'cc', 'name']) {
      expect(isSecretControl(el('input', { autocomplete })), autocomplete).toBe(false)
    }
  })
})

describe('a payment select', () => {
  const form = (): RecorderNode =>
    el('form', {}, 1, [
      el('select', { autocomplete: 'billing cc-exp-month', value: '07' }, 2, [
        el('option', { value: '06' }, 3, [text('06')]),
        el('option', { value: '07', selected: true }, 4, [text('07')]),
        el('optgroup', { label: 'late' }, 5, [el('option', { value: '12', selected: true }, 6, [text('12')])])
      ]),
      el('select', { name: 'country', value: 'NL' }, 7, [el('option', { value: 'NL', selected: true }, 8)])
    ])

  it('is a secret control; an ordinary select is not', () => {
    expect(isSecretControl(el('select', { autocomplete: 'cc-exp-year' }))).toBe(true)
    expect(isSecretControl(el('select', { name: 'country' }))).toBe(false)
  })

  it('in a snapshot, keeps its options but not which one is chosen', () => {
    const [out] = run([snapshot(form())])
    const json = JSON.stringify(out)
    const secret = ((out.data as { node: RecorderNode }).node.childNodes ?? [])[0] as RecorderNode
    expect(secret.attributes?.value).toBe('')
    expect(json).not.toMatch(/"value":"07","selected":true/)
    expect(realChoices(JSON.stringify(secret))).toBe(0)
    // The ordinary select keeps its choice.
    expect(json).toContain('"value":"NL"')
    expect(json).toContain('"selected":true')
  })

  it('a choice made later, as an input event or an option attribute change, does not travel', () => {
    const [, picked, changed, ordinary] = run([
      snapshot(form()),
      input(2, '12'),
      mutation({ attributes: [{ id: 3, attributes: { selected: '' } }, { id: 2, attributes: { value: '06' } }] }),
      input(7, 'DE')
    ])
    expect((picked.data as { text: string }).text).toBe('')
    expect(JSON.stringify(changed)).not.toContain('"selected"')
    expect(JSON.stringify(changed)).not.toContain('06')
    expect((ordinary.data as { text: string }).text).toBe('DE')
  })

  it('an option added to a secret select later carries no choice', () => {
    const [, added] = run([snapshot(form()), mutation({ adds: [{ parentId: 5, nextId: null, node: el('option', { value: '11', selected: true }, 9) }] })])
    expect(JSON.stringify(added)).not.toContain('"selected"')
  })

  it('a select that becomes a payment field later is masked from then on', () => {
    const [, , typed] = run([snapshot(form()), mutation({ attributes: [{ id: 7, attributes: { autocomplete: 'cc-type' } }] }), input(7, 'visa')])
    expect((typed.data as { text: string }).text).toBe('')
  })
})

describe('hidden and secret controls change after the snapshot', () => {
  const page = (): RecorderNode =>
    el('form', {}, 1, [el('input', { type: 'hidden', name: 'authenticity_token', value: 'tok-1' }, 2), el('input', { type: 'text', name: 'q', value: 'hi' }, 3)])

  it('a hidden value a script rewrites, or an input event on it, is empty', () => {
    const [, rewritten, typed] = run([snapshot(page()), mutation({ attributes: [{ id: 2, attributes: { value: 'tok-2' } }] }), input(2, 'tok-3')])
    expect(JSON.stringify(rewritten)).not.toContain('tok-2')
    expect((typed.data as { text: string }).text).toBe('')
  })

  it('a field turned hidden and filled in one change is masked by its new type', () => {
    const [, out] = run([snapshot(page()), mutation({ attributes: [{ id: 3, attributes: { type: 'hidden', value: 'sig-9' } }] })])
    expect(JSON.stringify(out)).not.toContain('sig-9')
  })

  it('a field turned into a one-time code is masked to its length', () => {
    const [, , typed] = run([snapshot(page()), mutation({ attributes: [{ id: 3, attributes: { autocomplete: 'section-2fa one-time-code' } }] }), input(3, '123456')])
    expect((typed.data as { text: string }).text).toBe('••••••')
  })

  it('a hidden input added later is empty', () => {
    const [, added] = run([snapshot(page()), mutation({ adds: [{ parentId: 1, nextId: null, node: el('input', { type: 'hidden', value: 'nonce-5' }, 9) }] })])
    expect(JSON.stringify(added)).not.toContain('nonce-5')
  })

  it('a secret textarea’s text never travels, in its value or its text child', () => {
    const tree = el('textarea', { autocomplete: 'one-time-code', value: '424242' }, 4, [text('424242', 5)])
    const out = JSON.stringify(maskTree(tree))
    expect(out).not.toContain('424242')
    expect(out).toContain('••••••')
  })
})

describe('a meta tag', () => {
  const head = (): RecorderNode =>
    el('head', {}, 1, [
      el('meta', { name: 'viewport', content: 'width=device-width' }, 2),
      el('meta', { charset: 'utf-8' }, 3),
      el('meta', { name: 'csrf-token', content: 'csrf-abc' }, 4),
      el('meta', { name: 'csrf-param', content: 'authenticity_token' }, 5),
      el('meta', { name: '_csrf', content: 'csrf-def' }, 6),
      el('meta', { property: 'og:url', content: 'https://site.example/me?session=s1' }, 7),
      el('meta', { 'http-equiv': 'refresh', content: '0;url=https://site.example/next?t=1' }, 8),
      el('meta', { name: 'color-scheme', content: 'light dark' }, 9),
      el('meta', { name: 'x-api-key', content: 'key-123' }, 10)
    ])

  it('keeps what lays the page out, and drops every other content (a CSRF token, an API key, an address)', () => {
    const out = JSON.stringify(maskTree(head()))
    for (const secret of ['csrf-abc', 'csrf-def', 'authenticity_token', 'session=s1', 't=1', 'key-123']) expect(out).not.toContain(secret)
    expect(out).toContain('width=device-width')
    expect(out).toContain('light dark')
    expect(out).toContain('"charset":"utf-8"')
    expect(out).toContain('csrf-token')
  })

  it('a meta added later, or whose content a script rewrites, carries no token', () => {
    const [, added, rewritten, viewport] = run([
      snapshot(el('html', {}, 0, [head()])),
      mutation({ adds: [{ parentId: 1, nextId: null, node: el('meta', { name: 'csrf-token', content: 'csrf-new' }, 20) }] }),
      mutation({ attributes: [{ id: 4, attributes: { content: 'csrf-rotated' } }] }),
      mutation({ attributes: [{ id: 2, attributes: { content: 'width=500' } }] })
    ])
    expect(JSON.stringify(added)).not.toContain('csrf-new')
    expect(JSON.stringify(rewritten)).not.toContain('csrf-rotated')
    expect(JSON.stringify(viewport)).toContain('width=500')
  })

  it('a meta renamed to a token and filled in one change carries no token', () => {
    const [, out] = run([snapshot(el('html', {}, 0, [head()])), mutation({ attributes: [{ id: 2, attributes: { name: 'csrf-token', content: 'csrf-x' } }] })])
    expect(JSON.stringify(out)).not.toContain('csrf-x')
  })
})

describe('through a session, as the phone gets it', () => {
  it('no secret of any kind is in what is sent', () => {
    const sent: string[] = []
    const session = new ReplicaSession({ checkpoint: () => undefined, schedule: (go) => (go(), () => undefined) })
    session.subscribe((message) => sent.push(JSON.stringify(message)))
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    const node = el('html', {}, 1, [
      el('head', {}, 2, [el('meta', { name: 'csrf-token', content: 'csrf-abc' }, 3)]),
      el('body', {}, 4, [
        el('select', { autocomplete: 'section-pay cc-exp-year', value: '2031' }, 5, [el('option', { value: '2031', selected: true }, 6)]),
        el('input', { autocomplete: 'billing cc-number', value: '4111111111111111' }, 7),
        el('input', { type: 'hidden', value: 'nonce-1' }, 8)
      ])
    ])
    session.accept(JSON.stringify({ k: 'ev', e: snapshot(node) }))
    session.accept(JSON.stringify({ k: 'ev', e: input(7, '4111111111111112') }))
    session.accept(JSON.stringify({ k: 'ev', e: mutation({ attributes: [{ id: 8, attributes: { value: 'nonce-2' } }] }) }))
    session.flush()
    const all = sent.join('\n')
    for (const secret of ['csrf-abc', '4111111111111111', '4111111111111112', 'nonce-1', 'nonce-2']) expect(all, secret).not.toContain(secret)
    expect(realChoices(all)).toBe(0)
  })
})
