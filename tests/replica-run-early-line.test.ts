// THE LINE OPENS WHILE THE CODE LOADS (replica/replica-run.ts, QA 2026-12-01: load time).
//
// The first card opened on a phone was slow because the code and the line were
// serial: the run waited for the host frame and rrweb's chunk (~525 KB) before
// it even opened the replica socket, and only then did the snapshot start. Now
// the line opens first; what the Mac says while the code loads is held
// (replica-early-buffer.ts) and drawn, in order, once the surface is ready.
//
//   - held messages are applied in the order they came once ready;
//   - the hold is sized against the biggest snapshot the wire accepts, so such
//     a snapshot is drawn from it, never sent again (an overflow:
//     replica-run-overflow.test.ts);
//   - a line that fails before ready is the picture ('refused') as before;
//   - a card closed before ready closes the line and draws nothing;
//   - code loading keeps its own bound; once ready, the bound is silence again;
//   - the code may be ready before the line is open; a loader that throws is a broken load.
import { describe, expect, it } from 'vitest'
import { REPLICA_SNAPSHOT_MAX, snapshotChunks } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { REPLICA_LOAD_MS, REPLICA_MOUNT_MS } from '../src/renderer/src/replica/replica-run'
import { DOC_ID, runRig, ticks, type RunRig } from './support/replica-run-rig'

const META = { type: 4, timestamp: 1, data: { href: '', width: 390, height: 700 } }
const full = (text = ''): object => ({
  type: 2,
  timestamp: 1,
  data: { node: { type: 0, id: DOC_ID, childNodes: text === '' ? [] : [{ type: 3, id: 2, textContent: text }] }, initialOffset: { left: 0, top: 0 } }
})
const hello = (gen: number): object => ({ t: 'rhello', v: 1, gen, title: 'p', vw: 390, vh: 700 })
const textOp = (value: string): RecordedEvent => ({ type: 3, timestamp: 2, data: { source: 0, texts: [{ id: 9, value }], attributes: [], removes: [], adds: [] } })
const mut = (gen: number, seq: number, value: string): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify([textOp(value)]) })
/** One gen from its start, as the Mac sends it on a line that opens or asks again. */
const gen = (n: number, text = ''): object[] => [hello(n), ...snapshotChunks(n, JSON.stringify([META, full(text)]))]

const kinds = (r: RunRig): string[] => r.phases.map((p) => (p.kind === 'picture' ? `picture ${p.reason}` : p.kind))
const sentOf = (r: RunRig, t: string): object[] => r.socket().sent.filter((m) => m.t === t)
const drawnTexts = (r: RunRig): string[] =>
  r.drawn.flatMap((e) => (e.type === 3 ? ((e.data as { texts?: { value: string }[] }).texts ?? []).map((one) => one.value) : []))

describe('the line opens while the code loads', () => {
  it('the socket is opened at once, before the host and rrweb are ready', async () => {
    const r = runRig({ held: true })
    expect(r.sockets).toHaveLength(1)
    await ticks()
    expect(r.phases).toEqual([])
  })

  it('what arrives before the surface is held, then applied in the order it came', async () => {
    const r = runRig({ held: true })
    for (const message of [...gen(1), mut(1, 1, 'a'), mut(1, 2, 'b')]) r.receive(message)
    await ticks()
    expect(r.drawn).toEqual([])
    expect(r.phases).toEqual([])
    r.ready()
    await ticks()
    expect(kinds(r)).toEqual(['native'])
    expect(r.drawn.map((e) => e.type)).toEqual([4, 2, 3, 3])
    expect(drawnTexts(r)).toEqual(['a', 'b'])
    expect(sentOf(r, 'rnative')).toEqual([{ t: 'rnative', gen: 1 }])
    // Held messages and live ones are one stream: the next batch follows them.
    r.receive(mut(1, 3, 'c'))
    await ticks()
    expect(drawnTexts(r)).toEqual(['a', 'b', 'c'])
    expect(sentOf(r, 'rresync')).toEqual([])
  })

  it('part held and part live: the held part is drawn first', async () => {
    const r = runRig({ held: true })
    const [first, ...rest] = gen(1)
    r.receive(first)
    r.ready()
    await ticks()
    for (const message of rest) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native'])
  })

  it('only one line: none is opened again when the code is ready', async () => {
    const r = runRig({ held: true })
    r.ready()
    await ticks()
    expect(r.sockets).toHaveLength(1)
  })
})

describe('the hold is sized against the biggest snapshot a phone takes', () => {
  // Review 2026-12-02: a 1 MB hold cut any heavier snapshot that arrived whole while the code loaded,
  // and the gen was sent again. A snapshot the wire accepts is drawn from the hold, once.
  it('a 1.5 MB snapshot that arrives whole while the code loads is drawn from the hold, nothing asked again', async () => {
    const r = runRig({ held: true })
    for (const message of gen(1, 'y'.repeat(1_500_000))) r.receive(message)
    r.ready()
    await ticks()
    expect(kinds(r)).toEqual(['native'])
    expect(sentOf(r, 'rresync')).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it('a snapshot just under the wire’s limit, with changes behind it, is drawn from the hold too', async () => {
    const r = runRig({ held: true })
    const heavy = gen(1, 'y'.repeat(REPLICA_SNAPSHOT_MAX - 4096))
    expect(heavy.length).toBeGreaterThan(100)
    for (const message of [...heavy, mut(1, 1, 'a'), mut(1, 2, 'b')]) r.receive(message)
    r.ready()
    await ticks()
    expect(kinds(r)).toEqual(['native'])
    expect(drawnTexts(r)).toEqual(['a', 'b'])
    expect(r.socket().sent).toEqual([{ t: 'rnative', gen: 1 }])
  })
})

// What is past the hold (an overflow): replica-run-overflow.test.ts.

describe('the code ready before the line is open', () => {
  it('nothing is sent while it connects; once open, the copy is drawn and rnative said', async () => {
    const r = runRig({ opensLater: true })
    await ticks()
    expect(r.socket().readyState).toBe(0)
    expect(r.phases).toEqual([])
    r.socket().readyState = 1
    for (const message of gen(1)) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native'])
    expect(r.socket().sent).toEqual([{ t: 'rnative', gen: 1 }])
  })

  it('a line still connecting is timed by silence from its dial', async () => {
    const r = runRig({ opensLater: true })
    await ticks()
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    expect(r.phases).toEqual([])
    r.clock.advance(1)
    expect(kinds(r)).toEqual(['picture timeout'])
    expect(r.socket().readyState).toBe(3)
  })
})

describe('a loader that throws as it is asked', () => {
  it('is a broken load: the run does not throw, the card is the picture, the line is closed', async () => {
    const made: RunRig[] = []
    expect(() => void made.push(runRig({ loadThrows: true }))).not.toThrow()
    const r = made[0]
    await ticks()
    expect(kinds(r)).toEqual(['picture broken'])
    expect(r.socket().readyState).toBe(3)
    r.clock.advance(REPLICA_LOAD_MS)
    expect(r.phases).toHaveLength(1)
  })
})

describe('a line that ends before the surface is ready', () => {
  it('fails: the picture at once, said refused, not dialled again for, and nothing held is drawn', async () => {
    const r = runRig({ held: true })
    r.receive(hello(1))
    r.socket().fail()
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'refused' }])
    expect(r.closedLines).toEqual([false])
    r.ready()
    await ticks()
    r.clock.advance(REPLICA_LOAD_MS)
    expect(r.phases).toHaveLength(1)
    expect(r.drawn).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it('the Mac closes it: the same', async () => {
    const r = runRig({ held: true })
    for (const message of gen(1)) r.receive(message)
    r.socket().drop()
    r.ready()
    await ticks()
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'refused' }])
    expect(r.closedLines).toEqual([false])
    expect(r.drawn).toEqual([])
  })

  it('cannot be opened at all: the picture, said broken', async () => {
    const r = runRig({ held: true, unopenable: true })
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'broken' }])
    r.ready()
    await ticks()
    expect(r.phases).toHaveLength(1)
    expect(r.drawn).toEqual([])
  })
})

describe('a card closed before the surface is ready', () => {
  it('closes the line, lets go of what it held, and draws nothing when the code comes', async () => {
    const r = runRig({ held: true })
    for (const message of gen(1)) r.receive(message)
    r.run.stop()
    expect(r.socket().readyState).toBe(3)
    expect(r.socket().onmessage).toBeNull()
    r.ready()
    await ticks()
    r.clock.advance(REPLICA_LOAD_MS)
    expect(r.drawn).toEqual([])
    expect(r.phases).toEqual([])
    expect(r.socket().sent).toEqual([])
    expect(r.closedLines).toEqual([])
  })
})

describe('the bounds with the line open early', () => {
  it('a line that says nothing while the code loads is the picture at the silence bound from its dial, code or no code', async () => {
    const r = runRig({ held: true })
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    expect(r.phases).toEqual([])
    r.clock.advance(1)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
    expect(r.socket().readyState).toBe(3)
  })

  it('once the Mac has said anything, the wait is the code’s own bound from the run’s start, however quiet the line after', async () => {
    const r = runRig({ held: true })
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    r.receive(hello(1))
    r.clock.advance(REPLICA_LOAD_MS - REPLICA_MOUNT_MS)
    expect(r.phases).toEqual([])
    expect(r.socket().readyState).toBe(1)
    r.clock.advance(1)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
  })

  it('once ready, a copy not drawn is timed by silence, from the moment the held part is drawn', async () => {
    const r = runRig({ held: true })
    r.receive(hello(1))
    r.clock.advance(REPLICA_MOUNT_MS * 2)
    r.ready()
    await ticks()
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    expect(r.phases).toEqual([])
    // The Mac saying anything is progress, as before.
    r.receive(hello(1))
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    expect(r.phases).toEqual([])
    r.clock.advance(1)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
    expect(r.socket().readyState).toBe(3)
  })

  it('the code past its own bound: the picture, the line closed, what was held never drawn', async () => {
    const r = runRig({ held: true })
    for (const message of gen(1)) r.receive(message)
    r.clock.advance(REPLICA_LOAD_MS)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
    expect(r.socket().readyState).toBe(3)
    expect(r.closedLines).toEqual([])
    r.ready()
    await ticks()
    expect(r.drawn).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })
})
