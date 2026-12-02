// ONCE SECRET, SECRET FOR THE DOCUMENT (review 2026-12-02, blocking: password -> text "show password" sent the value in the clear).
// main/replica/replica-controls.ts (sticky), shared/replica-sanitize.ts (masking), main/replica/replica-session.ts (document, backstop).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReplicaControls } from '../src/main/replica/replica-controls'
import { StickySecrets } from '../src/main/replica/replica-sticky'
import { ReplicaSession } from '../src/main/replica/replica-session'
import { createReplicaIntents, type ReplicaPage } from '../src/main/replica/replica-intents'
import type { RecorderEvent, RecorderNode } from '../src/shared/replica-sanitize'

const SENTINEL = 'Sentinel-Pw-7Q2x'
const el = (tagName: string, attributes: Record<string, string | boolean | null>, id: number, childNodes: RecorderNode[] = []): RecorderNode => ({ type: 2, tagName, attributes, id, childNodes })
const tx = (textContent: string, id: number): RecorderNode => ({ type: 3, textContent, id })
const snapshot = (node: RecorderNode): RecorderEvent => ({ type: 2, data: { node, initialOffset: { top: 0, left: 0 } } })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })
const input = (id: number, text: string): RecorderEvent => ({ type: 3, data: { source: 5, id, text, isChecked: false } })

/** A sign-in form: a password field (5, name=pw), a one-time code (6), and an echo paragraph (7 > text 8). */
const form = (pw: Record<string, string | null> = { type: 'password', name: 'pw', value: SENTINEL }): RecorderNode =>
  el('html', {}, 1, [
    el('body', {}, 2, [
      el('input', pw, 5),
      el('input', { type: 'text', autocomplete: 'one-time-code', value: '913377' }, 6),
      el('p', {}, 7, [tx('hello', 8)])
    ])
  ])

/** A session on a document, and every byte it sends (and every log line). */
function watched(doc: string | null = 'doc-A') {
  const out: string[] = []
  const session = new ReplicaSession({ checkpoint: () => undefined, flushMs: 0, schedule: (go) => (go(), () => undefined) })
  session.subscribe((message) => void out.push(JSON.stringify(message)))
  const hello = (token: string | null = doc): void =>
    session.accept(JSON.stringify({ k: 'hello', title: 'Sign in', vw: 390, vh: 844, ...(token === null ? {} : { doc: token, rec: `rec-${token}`, store: 'new' }) }))
  const send = (event: RecorderEvent): void => {
    session.accept(JSON.stringify({ k: 'ev', e: event }))
    session.flush()
  }
  hello()
  // Snapshots and batches carry their events as JSON text inside the message: read with that inner escaping undone.
  return { session, out, hello, send, all: () => out.join('\n').replace(/\\"/g, '"') }
}

const logs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  logs.length = 0
})
const spyLogs = (): void => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(' ')))
  }
}

describe('a password field revealed (password -> text)', () => {
  it('its value never travels again: not by attribute, typing, the same batch, or a recovery snapshot; the copy keeps it a password', () => {
    spyLogs()
    const w = watched()
    w.send(snapshot(form()))
    const before = w.out.length
    // "Show password": the page turns the field into text.
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'text' } }] }))
    w.send(input(5, `${SENTINEL}9`))
    w.send(mutation({ attributes: [{ id: 5, attributes: { value: `${SENTINEL}99` } }] }))
    // Type change and value in one batch.
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'password' } }] }))
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'text', value: `${SENTINEL}999` } }] }))
    // A recovery snapshot of the same document, the field now plain text.
    w.hello()
    w.send(snapshot(form({ type: 'text', name: 'pw', value: SENTINEL })))
    const after = w.out.slice(before).join('\n').replace(/\\"/g, '"')
    expect(after).not.toContain(SENTINEL)
    // The copy never shows the field as text: every type it is given is password.
    expect(after).not.toMatch(/"type":"text","name":"pw"/)
    expect(after).not.toMatch(/"id":5,"attributes":\{[^}]*"type":"text"/)
    expect(after).toContain('"type":"password"')
    expect(w.all()).not.toContain(SENTINEL)
    expect(logs.join('\n')).not.toContain(SENTINEL)
  })

  it('a one-time code whose autocomplete is removed stays masked, and its autocomplete stays on the copy', () => {
    const w = watched()
    w.send(snapshot(form()))
    w.send(mutation({ attributes: [{ id: 6, attributes: { autocomplete: null } }] }))
    w.send(input(6, '913378'))
    expect(w.all()).not.toContain('913378')
    expect(w.all()).not.toContain('913377')
    expect(w.all()).toContain('one-time-code')
  })

  it('moved (removed and added back with its id), or re-rendered under a new id with the same name: still masked', () => {
    const w = watched()
    w.send(snapshot(form()))
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'text' } }] }))
    w.send(mutation({ removes: [{ parentId: 2, id: 5 }], adds: [{ parentId: 7, nextId: null, node: el('input', { type: 'text', name: 'pw', value: SENTINEL }, 5) }] }))
    w.send(mutation({ adds: [{ parentId: 2, nextId: null, node: el('input', { type: 'text', name: 'pw', value: `${SENTINEL}-new` }, 50) }] }))
    w.send(input(50, `${SENTINEL}-typed`))
    expect(w.all()).not.toContain(SENTINEL)
  })

  it('the backstop: the value shown anywhere else (an echo, a nameless re-render, the title) is blanked', () => {
    const w = watched()
    w.send(snapshot(form()))
    w.send(mutation({ texts: [{ id: 8, value: `You typed ${SENTINEL}` }] }))
    w.send(mutation({ adds: [{ parentId: 2, nextId: null, node: el('input', { type: 'text', value: SENTINEL }, 60) }] }))
    w.session.accept(JSON.stringify({ k: 'hello', title: `Welcome ${SENTINEL}`, vw: 390, vh: 844, doc: 'doc-A', rec: 'rec-doc-A', store: 'new' }))
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).toContain('You typed ')
  })

  it('a recovery snapshot that holds the revealed value and an echo of it: both blanked, even when the value is first seen there', () => {
    const w = watched()
    // The value was never seen in the clear before (rrweb masks a password's typing itself).
    w.send(snapshot(form({ type: 'password', name: 'pw', value: '' })))
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'text' } }] }))
    w.hello()
    const page = form({ type: 'text', name: 'pw', value: SENTINEL })
    const echo = { ...page, childNodes: [{ ...(page.childNodes?.[0] as RecorderNode), childNodes: [...((page.childNodes?.[0] as RecorderNode).childNodes ?? []), el('p', {}, 30, [tx(`You typed ${SENTINEL}`, 31)])] }] }
    w.send(snapshot(echo))
    expect(w.all()).not.toContain(SENTINEL)
  })

  it('the main process takes no raw values from the page: a secrets message is ignored and never sent on (the page masks echoes itself)', () => {
    const w = watched()
    w.send(snapshot(form()))
    w.session.accept(JSON.stringify({ k: 'secrets', v: ['plain words here'] }))
    w.send(mutation({ texts: [{ id: 8, value: 'plain words here' }] }))
    // Not taken as a secret: only the page knows its secrets' values (recorder-script.ts), so an echo is masked there.
    expect(w.all()).toContain('plain words here')
    expect(w.all()).not.toContain('"k":"secrets"')
  })

  it('the Mac’s backstop: 40 hidden values never push a password out, and a hidden "false" never blanks the word', () => {
    const w = watched()
    const hiddenInputs = Array.from({ length: 40 }, (_, n) => el('input', { type: 'hidden', name: `h${n}`, value: `hidden-value-${n}` }, 100 + n))
    w.send(
      snapshot(
        el('html', {}, 1, [
          // Order matters to a newest-kept list: the password before and after the hidden ones.
          el('body', {}, 2, [...hiddenInputs, el('input', { type: 'password', name: 'pw', value: SENTINEL }, 5), ...hiddenInputs.map((h, n) => ({ ...h, id: 200 + n, attributes: { ...h.attributes, value: `hidden-later-${n}` } })), el('input', { type: 'hidden', value: 'false' }, 99), el('p', {}, 7, [tx('Remember me: false', 8)])])
        ])
      )
    )
    w.send(mutation({ texts: [{ id: 8, value: `Remember me: false; you typed ${SENTINEL}` }] }))
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).toContain('Remember me: false')
  })

  it('the backstop never breaks the JSON: a numeric-looking secret is blanked only inside strings', () => {
    const w = watched()
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'password', value: '123456' }, 123456)])])))
    w.send(mutation({ texts: [{ id: 123456, value: 'code 123456' }] }))
    for (const text of w.out) expect(() => JSON.parse(text)).not.toThrow()
    expect(w.all()).toContain('"id":123456')
    expect(w.all()).not.toContain('code 123456')
  })
})

describe('which document: a navigation is a fresh start, anything unknown is the picture', () => {
  it('a new document (another token) reuses ids freely: an ordinary field there is not masked', () => {
    const w = watched('doc-A')
    w.send(snapshot(form()))
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'text' } }] }))
    w.hello('doc-B')
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'text', name: 'q', value: 'search words' }, 5)])])))
    w.send(input(5, 'search words!'))
    expect(w.all()).toContain('search words!')
  })

  it('a hello that does not say who it is: the picture, nothing of that gen sent (fail closed)', () => {
    const w = watched('doc-A')
    w.send(snapshot(form()))
    w.hello(null)
    w.send(snapshot(form({ type: 'text', name: 'pw', value: SENTINEL })))
    expect(w.session.picture).toBe(true)
    expect(w.all()).not.toContain(SENTINEL)
  })

  it('the same document again (a checkpoint, a recorder put back in) keeps it', () => {
    const w = watched('doc-A')
    w.send(snapshot(form()))
    w.hello('doc-A')
    w.send(snapshot(form({ type: 'text', name: 'pw', value: SENTINEL })))
    expect(w.all()).not.toContain(SENTINEL)
  })
})

describe('editing a revealed field from the phone', () => {
  it('the session says the field is masked, and the edit tells the page its value is a mask', async () => {
    const w = watched()
    w.send(snapshot(form()))
    w.send(mutation({ attributes: [{ id: 5, attributes: { type: 'text' } }] }))
    expect(w.session.masked(5)).toBe(true)
    expect(w.session.masked(7)).toBe(false)
    const calls: { name: string; args: unknown[] }[] = []
    const page: ReplicaPage = {
      control: async (name: string, args: unknown[]) => {
        calls.push({ name, args })
        return name === 'edit' ? { kind: 'text', insert: 'x' } : { x: 1, y: 1, inView: true }
      },
      input: async () => undefined
    } as unknown as ReplicaPage
    const intents = createReplicaIntents(page, { current: () => w.session.gen, masked: (id) => w.session.masked(id) })
    await intents.act({ t: 'rintent', gen: w.session.gen, aid: 1, kind: 'input', id: 5, value: '•••x' } as never)
    await intents.act({ t: 'rintent', gen: w.session.gen, aid: 2, kind: 'input', id: 7, value: 'plain' } as never)
    const edits = calls.filter((call) => call.name === 'edit').map((call) => call.args)
    expect(edits).toEqual([
      [5, '•••x', 1],
      [7, 'plain']
    ])
  })
})

describe('the index itself', () => {
  it('stickiness survives the snapshot reset of the same document, and a new document clears it', () => {
    const controls = new ReplicaControls()
    controls.update(snapshot(form()))
    controls.update(snapshot(form({ type: 'text', name: 'pw', value: 'x' })))
    expect(controls.lookup(5)?.attributes?.type).toBe('password')
    controls.useDocument(new StickySecrets())
    controls.update(snapshot(form({ type: 'text', name: 'pw', value: 'x' })))
    expect(controls.lookup(5)?.attributes?.type).toBe('text')
  })
})
