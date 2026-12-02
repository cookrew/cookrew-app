// WHICH DOCUMENT AND WHICH RECORDER, AND UNTRUSTED INPUT (security audit 2026-12-02: A -> B -> A and recorder restarts
// reused ids; raw passwords reached the main process). main/replica/replica-session.ts, replica-sticky.ts.
import { describe, expect, it, vi } from 'vitest'
import { REPLICA_EVENT_DEPTH_MAX, ReplicaSession } from '../src/main/replica/replica-session'
import type { RecorderEvent, RecorderNode } from '../src/shared/replica-sanitize'
import type { ReplicaDown } from '../src/shared/replica-wire'

const el = (tagName: string, attributes: Record<string, string | null>, id: number, childNodes: RecorderNode[] = []): RecorderNode => ({ type: 2, tagName, attributes, id, childNodes })
const snapshot = (node: RecorderNode): RecorderEvent => ({ type: 2, data: { node, initialOffset: { top: 0, left: 0 } } })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })
const input = (id: number, text: string): RecorderEvent => ({ type: 3, data: { source: 5, id, text, isChecked: false } })

type Hello = { doc?: string; rec?: string; store?: string }

function watched() {
  const said: ReplicaDown[] = []
  const session = new ReplicaSession({ checkpoint: () => undefined, flushMs: 0, schedule: (go) => (go(), () => undefined) })
  session.subscribe((message) => void said.push(message))
  const hello = (who: Hello): void => session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, ...who }))
  const send = (event: RecorderEvent): void => {
    session.accept(JSON.stringify({ k: 'ev', e: event }))
    session.flush()
  }
  // For a document nested deeper than the bound: JSON.stringify recurses and a
  // CI runner's smaller stack overflows on 3 000 levels before the session ever
  // sees the payload (0.7.0's CI: "Maximum call stack size exceeded" in this
  // test's own helper). The text is built here instead.
  const sendJSON = (raw: string): void => {
    session.accept(raw)
    session.flush()
  }
  const text = (): string => said.map((m) => JSON.stringify(m)).join('\n').replace(/\\"/g, '"')
  return { session, said, hello, send, sendJSON, text }
}

/** A page with a password field that has a key (5, name=pw) and an unrelated text field (6). */
const signIn = (pwType = 'password'): RecorderNode =>
  el('html', {}, 1, [el('body', {}, 2, [el('input', { type: pwType, name: 'pw', value: '••••' }, 5), el('input', { type: 'text', value: 'hello' }, 6)])])

describe('who is speaking', () => {
  it('a hello that does not say its document, its recorder or its store is the picture (fail closed)', () => {
    for (const who of [{}, { doc: 'A' }, { doc: 'A', rec: 'r1' }, { rec: 'r1', store: 'new' }] as Hello[]) {
      const w = watched()
      w.hello(who)
      expect(w.session.picture, JSON.stringify(who)).toBe(true)
      expect(w.said.at(-1)).toMatchObject({ t: 'rhello', picture: true })
      expect(w.said.at(-1)).not.toHaveProperty('pending')
    }
  })

  it('a known document whose page store is new again (its sensitivity lost) cannot be proven safe: the picture', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    w.send(snapshot(signIn()))
    w.hello({ doc: 'A', rec: 'r2', store: 'new' })
    expect(w.session.picture).toBe(true)
    // The page kept its store: the recorder put back in is believed.
    w.hello({ doc: 'A', rec: 'r3', store: 'kept' })
    expect(w.session.picture).toBe(false)
  })

  it('A -> B -> A: what was secret in A holds again in A, by key; B starts clean', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'a1', store: 'new' })
    w.send(snapshot(signIn()))
    w.hello({ doc: 'B', rec: 'b1', store: 'new' })
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'text', name: 'pw', value: 'b-field-in-clear' }, 5)])])))
    expect(w.text()).toContain('b-field-in-clear')
    // Back to A: a new recorder there (its ids start over), the field now revealed as text.
    w.hello({ doc: 'A', rec: 'a2', store: 'kept' })
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'text', name: 'pw', value: 'a-secret-plain' }, 9)])])))
    w.send(input(9, 'a-secret-plainer'))
    expect(w.text()).not.toContain('a-secret-plain')
  })

  it('a new recorder in the same document: its ids are new, an old id names nothing (no mismatched reuse)', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'password', value: '' }, 5)])])))
    w.hello({ doc: 'A', rec: 'r2', store: 'kept' })
    // In r2, id 5 is an ordinary search box: it is not masked because r1's id 5 was a password.
    w.send(snapshot(el('html', {}, 1, [el('body', {}, 2, [el('input', { type: 'search', value: 'search words' }, 5)])])))
    w.send(input(5, 'search words two'))
    expect(w.text()).toContain('search words two')
  })

  it('the main process accepts no raw secret values from a recorder: a secrets message is ignored', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    w.send(snapshot(signIn()))
    w.session.accept(JSON.stringify({ k: 'secrets', v: ['hello'] }))
    w.send(mutation({ attributes: [{ id: 6, attributes: { value: 'hello there' } }] }))
    expect(w.text()).toContain('hello there')
  })
})

describe('untrusted recorder output', () => {
  /** A div nested depth deep round a leaf, as JSON text (stringify would recurse). */
  const deepNodeJSON = (depth: number): string => {
    let out = ''
    for (let n = 0; n < depth; n += 1) out += `{"type":2,"tagName":"div","attributes":{},"id":${n + 10},"childNodes":[`
    out += `{"type":2,"tagName":"b","attributes":{},"id":${depth + 10},"childNodes":[]}`
    return out + ']}'.repeat(depth)
  }

  it('a snapshot deeper than the bound is the picture, checked without recursion, never thrown', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    const deep = '{"k":"ev","e":{"type":2,"data":{"node":' + deepNodeJSON(REPLICA_EVENT_DEPTH_MAX + 50) + ',"initialOffset":{"top":0,"left":0}}}}'
    expect(() => w.sendJSON(deep)).not.toThrow()
    expect(w.session.picture).toBe(true)
  })

  it('a change nested past the bound is the picture too, and a later document still works', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    w.send(snapshot(signIn()))
    const deepAdd = '{"k":"ev","e":{"type":3,"data":{"source":0,"adds":[{"parentId":2,"nextId":null,"node":' + deepNodeJSON(REPLICA_EVENT_DEPTH_MAX + 5) + '}],"removes":[],"texts":[],"attributes":[]}}}'
    w.sendJSON(deepAdd)
    expect(w.session.picture).toBe(true)
    w.hello({ doc: 'C', rec: 'c1', store: 'new' })
    w.send(snapshot(signIn()))
    expect(w.session.picture).toBe(false)
  })

  it('JSON that does not parse, or nests past what the parser can, is the picture, never thrown', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    w.send(snapshot(signIn()))
    expect(() => w.session.accept('{"k":"ev","e":{"type":3,"data":')).not.toThrow()
    expect(w.session.picture).toBe(true)
    const v = watched()
    v.hello({ doc: 'A', rec: 'r1', store: 'new' })
    expect(() => v.session.accept(`{"k":"ev","e":${'['.repeat(200_000)}${']'.repeat(200_000)}}`)).not.toThrow()
    expect(v.session.picture).toBe(true)
  })

  it('shapes the sanitizer does not expect (null children, numbers for nodes) never throw out of accept', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    const odd = [
      { type: 2, data: { node: { type: 2, tagName: 'input', attributes: null, childNodes: 7, id: 1 } } },
      { type: 2, data: { node: 5 } },
      { type: 3, data: { source: 0, adds: [{ parentId: 1, node: null }, 3], attributes: [null, { id: 'x' }], texts: [7, null] } },
      { type: 3, data: { source: 5, id: 'x', text: 9 } }
    ]
    for (const e of odd) expect(() => w.session.accept(JSON.stringify({ k: 'ev', e }))).not.toThrow()
  })

  it('an error inside processing is the picture for that gen, said once, and never escapes', () => {
    const w = watched()
    w.hello({ doc: 'A', rec: 'r1', store: 'new' })
    w.send(snapshot(signIn()))
    const payload = JSON.stringify({ k: 'ev', e: mutation({ texts: [{ id: 2, value: 'x' }] }) })
    const spy = vi.spyOn(JSON, 'stringify').mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(() => w.session.accept(payload)).not.toThrow()
      // Logged without the payload: what the recorder said may hold a page's text.
      expect(logged.mock.calls.flat().join(' ')).not.toContain('"texts"')
    } finally {
      spy.mockRestore()
      vi.restoreAllMocks()
    }
    expect(w.session.picture).toBe(true)
  })
})
