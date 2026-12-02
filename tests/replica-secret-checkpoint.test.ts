// A FIELD THAT TURNS SECRET: THE PICTURE AT ONCE, AND A BOUNDED NUMBER OF CHECKPOINTS (main/replica/replica-session.ts).
// Final review 2026-12-02: each secret toggle asked for a full snapshot, unbounded.
import { describe, expect, it } from 'vitest'
import { REPLICA_SECRET_CHECKPOINT_GAP_MS, ReplicaSession } from '../src/main/replica/replica-session'
import type { RecorderEvent, RecorderNode } from '../src/shared/replica-sanitize'
import type { ReplicaDown } from '../src/shared/replica-wire'
import { realChoices } from './support/replica-no-choice'

const el = (tagName: string, attributes: Record<string, string | boolean>, id: number, childNodes: RecorderNode[] = []): RecorderNode => ({ type: 2, tagName, attributes, id, childNodes })
const tx = (textContent: string, id: number): RecorderNode => ({ type: 3, textContent, id })
const snapshot = (node: RecorderNode): RecorderEvent => ({ type: 2, data: { node, initialOffset: { top: 0, left: 0 } } })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })

/** A select that starts ordinary (its choice shows) and turns secret (a one-time code: secret, not a payment field, so it recovers), and a plain text field. */
const page = (): RecorderNode =>
  el('html', {}, 1, [
    el('body', {}, 2, [
      el('select', { name: 'kind', value: 'visa' }, 10, [el('option', { value: 'amex' }, 11, [tx('Amex', 12)]), el('option', { value: 'visa', selected: true }, 13, [tx('Visa', 14)])]),
      el('input', { type: 'text', value: '' }, 20)
    ])
  ])

const toSecret = mutation({ attributes: [{ id: 10, attributes: { autocomplete: 'one-time-code' } }] })
const toPlain = mutation({ attributes: [{ id: 10, attributes: { autocomplete: 'off' } }] })

/** A session on a hand clock, its timers held for the test to run, and everything it said. */
function rig() {
  let now = 0
  const timers: { at: number; run: () => void; live: boolean }[] = []
  let asks = 0
  const said: ReplicaDown[] = []
  const session = new ReplicaSession({
    checkpoint: () => void (asks += 1),
    flushMs: 0,
    now: () => now,
    schedule: (run, ms) => {
      const timer = { at: now + ms, run, live: true }
      timers.push(timer)
      return () => void (timer.live = false)
    }
  })
  session.subscribe((message) => void said.push(message))
  const advance = (ms: number): void => {
    now += ms
    for (const timer of [...timers]) {
      if (timer.live && timer.at <= now) {
        timer.live = false
        timer.run()
      }
    }
  }
  const send = (event: RecorderEvent): void => session.accept(JSON.stringify({ k: 'ev', e: event }))
  /**
   * The recorder answers a checkpoint: a hello and a fresh snapshot of the page as it is now. `doc`: the page
   * navigated to a new document meanwhile (replica-session.ts · sameDocument); absent, the same document.
   */
  const answer = (node: RecorderNode, doc?: string): void => {
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: doc ?? 'doc-1', rec: doc ?? 'rec-1', store: 'new' }))
    send(snapshot(node))
  }
  answer(page())
  return { session, said, send, answer, advance, asks: () => asks, pending: () => timers.filter((t) => t.live).length }
}

const secretPage = (): RecorderNode => {
  const node = page()
  const select = (node.childNodes?.[0]?.childNodes?.[0] ?? null) as RecorderNode
  return { ...node, childNodes: [{ ...(node.childNodes?.[0] as RecorderNode), childNodes: [{ ...select, attributes: { ...select.attributes, autocomplete: 'one-time-code' } }, ...((node.childNodes?.[0]?.childNodes ?? []).slice(1) as RecorderNode[])] }] }
}

describe('which picture is for now and which is for good', () => {
  it('a field turned secret says pending (a fresh snapshot is coming), to the phone and to one that joins meanwhile', () => {
    const { said, send, session } = rig()
    const before = said.length
    send(toSecret)
    expect(said.slice(before)).toEqual([expect.objectContaining({ t: 'rhello', picture: true, pending: true })])
    expect(session.replay()).toEqual([expect.objectContaining({ t: 'rhello', picture: true, pending: true })])
  })

  it('a page that cannot be copied (a change over the wire’s bound) is the picture for good: no pending', () => {
    const { said, session } = rig()
    const before = said.length
    session.accept('{"k":"over"}')
    expect(said.slice(before)).toEqual([expect.objectContaining({ t: 'rhello', picture: true })])
    expect(said.slice(before)[0]).not.toHaveProperty('pending')
  })

  it('the deferred ask (inside the gap) still says pending: its snapshot comes, later', () => {
    const { said, send, answer } = rig()
    answer(page(), 'doc-1')
    send(toSecret)
    // A new document whose field starts ordinary again, turned secret inside the gap.
    answer(page(), 'doc-2')
    const before = said.length
    send(toSecret)
    expect(said.slice(before)).toEqual([expect.objectContaining({ picture: true, pending: true })])
  })

  it('in the same document a field once secret stays masked: turning it ordinary and back asks for nothing more', () => {
    const { session, send, answer, asks } = rig()
    send(toSecret)
    answer(page())
    expect(asks()).toBe(1)
    for (let n = 0; n < 50; n += 1) {
      send(toPlain)
      send(toSecret)
    }
    expect(asks()).toBe(1)
    expect(session.picture).toBe(false)
  })
})

describe('a field that turns secret after the snapshot', () => {
  it('the gen becomes the picture at once (the phone stops drawing what it held in the clear), and one checkpoint is asked', () => {
    const { session, said, send, asks } = rig()
    const before = said.length
    send(toSecret)
    expect(session.picture).toBe(true)
    expect(said.slice(before)).toEqual([expect.objectContaining({ t: 'rhello', picture: true })])
    expect(asks()).toBe(1)
  })

  it('100 toggles in one gen ask once; nothing of the field travels while the checkpoint is pending', () => {
    const { session, said, send, asks } = rig()
    const before = said.length
    for (let n = 0; n < 100; n += 1) {
      send(n % 2 === 0 ? toSecret : toPlain)
      send(mutation({ attributes: [{ id: 13, attributes: { selected: '' } }], texts: [{ id: 14, value: `Visa ${n}` }] }))
    }
    expect(asks()).toBe(1)
    expect(session.picture).toBe(true)
    // While pending: only the picture hello was said, and a phone that joins or resumes gets only that.
    expect(said.slice(before).map((m) => m.t)).toEqual(['rhello'])
    expect(session.replay()).toEqual([expect.objectContaining({ t: 'rhello', picture: true })])
  })

  it('the checkpoint, when it comes, is a new gen drawn masked; toggling on every new gen still asks at most once per gap', () => {
    const { session, said, send, answer, advance, asks, pending } = rig()
    answer(page(), 'nav-0')
    for (let n = 0; n < 100; n += 1) {
      // Every gen a new document (a navigation) whose field starts ordinary, then is turned secret.
      if (n > 0) answer(page(), `nav-${n}`)
      send(toSecret)
    }
    expect(asks()).toBe(1)
    expect(pending()).toBeLessThanOrEqual(1)
    advance(REPLICA_SECRET_CHECKPOINT_GAP_MS)
    expect(asks()).toBe(2)
    expect(pending()).toBe(0)
    // The latest gen came from the secret page: masked, with its no-choice option.
    answer(secretPage())
    expect(session.picture).toBe(false)
    const text = session.replay().map((m) => JSON.stringify(m)).join('\n')
    expect(text).not.toContain('Visa ')
    expect(realChoices(text)).toBe(0)
    expect(said.length).toBeGreaterThan(0)
  })

  it('a deferred ask is dropped when a new document came meanwhile (no picture left to repair)', () => {
    const { send, answer, advance, asks } = rig()
    answer(page(), 'doc-1')
    send(toSecret)
    answer(page(), 'doc-2')
    send(toSecret)
    expect(asks()).toBe(1)
    answer(page(), 'doc-3')
    advance(REPLICA_SECRET_CHECKPOINT_GAP_MS)
    expect(asks()).toBe(1)
  })

  it('a checkpoint that never comes leaves the picture: safe, and nothing more is sent or asked', () => {
    const { session, said, send, advance, asks } = rig()
    send(toSecret)
    const before = said.length
    advance(REPLICA_SECRET_CHECKPOINT_GAP_MS * 10)
    send(mutation({ texts: [{ id: 14, value: 'Visa late' }] }))
    expect(session.picture).toBe(true)
    expect(said.length).toBe(before)
    expect(asks()).toBe(1)
  })

  it('a history checkpoint already pending is not asked for twice', () => {
    const { session, send, asks } = rig()
    // Fill the history past its bound: the session asks for its own checkpoint first.
    for (let n = 0; n < 2100 && asks() === 0; n += 1) {
      send(mutation({ texts: [{ id: 12, value: `n${n}` }] }))
      session.flush()
    }
    expect(asks()).toBe(1)
    send(toSecret)
    expect(asks()).toBe(1)
    expect(session.picture).toBe(true)
  })
})
