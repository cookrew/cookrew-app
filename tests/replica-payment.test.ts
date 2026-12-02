// THE MAC'S SECOND LINE: A PAYMENT FIELD THAT REACHES THE SESSION MAKES ITS DOCUMENT THE PICTURE (replica-session.ts).
// The page decides first (sensitive-script.ts); should anything of a payment page still arrive, nothing of it is sent on.
import { describe, expect, it } from 'vitest'
import { ReplicaSession } from '../src/main/replica/replica-session'
import type { RecorderEvent, RecorderNode } from '../src/shared/replica-sanitize'
import type { ReplicaDown } from '../src/shared/replica-wire'

const el = (tagName: string, attributes: Record<string, string>, id: number, childNodes: RecorderNode[] = []): RecorderNode => ({ type: 2, tagName, attributes, id, childNodes })
const tx = (textContent: string, id: number): RecorderNode => ({ type: 3, textContent, id })
const snapshot = (node: RecorderNode): RecorderEvent => ({ type: 2, data: { node, initialOffset: { top: 0, left: 0 } } })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })

function watched() {
  const said: ReplicaDown[] = []
  const session = new ReplicaSession({ checkpoint: () => undefined, flushMs: 0, schedule: (go) => (go(), () => undefined) })
  session.subscribe((message) => void said.push(message))
  const hello = (doc = 'A', rec = 'r1', store = 'new'): void => session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc, rec, store }))
  const send = (event: RecorderEvent): void => {
    session.accept(JSON.stringify({ k: 'ev', e: event }))
    session.flush()
  }
  const text = (): string => said.map((m) => JSON.stringify(m)).join('\n')
  return { session, said, hello, send, text }
}

const plain = (): RecorderNode => el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'text', name: 'q' }, 5), el('p', {}, 7, [tx('hello', 8)])])])

describe('a payment field reaching the Mac', () => {
  it('in a snapshot (cc-* autocomplete, or a name that says card or CVC): the picture, nothing of it sent', () => {
    const fields: Record<string, string>[] = [
      { autocomplete: 'billing cc-number', value: '4242 4242' },
      { name: 'cardnumber', value: '4242 4242' },
      { id: 'cvc', value: '737' },
      { name: 'q', placeholder: 'Security code', value: '737' }
    ]
    for (const field of fields) {
      const w = watched()
      w.hello()
      w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', field, 5), el('p', {}, 7, [tx('Card 4242 4242, CVC 737', 8)])])])))
      expect(w.session.picture, JSON.stringify(field)).toBe(true)
      expect(w.text(), JSON.stringify(field)).not.toContain('4242')
      expect(w.text()).not.toContain('737')
    }
  })

  it('added later, or an ordinary field turned into one: the picture at once, that change not sent', () => {
    const added = watched()
    added.hello()
    added.send(snapshot(plain()))
    expect(added.session.picture).toBe(false)
    added.send(mutation({ adds: [{ parentId: 2, nextId: null, node: el('input', { autocomplete: 'cc-csc', value: '919' }, 30) }], texts: [{ id: 8, value: 'CVC 919' }] }))
    expect(added.session.picture).toBe(true)
    expect(added.text()).not.toContain('919')

    const turned = watched()
    turned.hello()
    turned.send(snapshot(plain()))
    turned.send(mutation({ attributes: [{ id: 5, attributes: { autocomplete: 'cc-number', value: '5555 4444' } }], texts: [{ id: 8, value: 'card 5555 4444' }] }))
    expect(turned.session.picture).toBe(true)
    expect(turned.text()).not.toContain('5555')
  })

  it('the document stays the picture: a checkpoint, a new recorder, or coming back to it; another document is drawn', () => {
    const w = watched()
    w.hello('A', 'r1')
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { autocomplete: 'cc-number' }, 5)])])))
    expect(w.session.picture).toBe(true)
    w.hello('A', 'r1')
    expect(w.session.picture).toBe(true)
    w.hello('A', 'r2', 'kept')
    expect(w.session.picture).toBe(true)
    w.hello('B', 'b1')
    w.send(snapshot(plain()))
    expect(w.session.picture).toBe(false)
    w.hello('A', 'r3', 'kept')
    expect(w.session.picture).toBe(true)
  })

  it('a password, a one-time code and an ordinary select are not payment: the copy is drawn', () => {
    const w = watched()
    w.hello()
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'password', name: 'pw' }, 5), el('input', { autocomplete: 'one-time-code' }, 6), el('select', { name: 'country' }, 7)])])))
    expect(w.session.picture).toBe(false)
  })
})
