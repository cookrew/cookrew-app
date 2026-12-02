// WHEN THE EARLY HOLD OVERFLOWS (replica/replica-run.ts, replica-early-buffer.ts; review 2026-12-02).
//
// The line opens while the code loads, and what the Mac says meanwhile is held,
// bounded. A hold that had to let go of anything has lost something the copy
// needs, and what it kept cannot be proven whole: it is never drawn, and the run
// never waits on it. Once the code is ready and the line is open, the run asks
// the Mac for the gen again (rresync: the Mac starts the latest gen over from its
// hello, main/replica/replica-viewer.ts · restart), exactly once; on a line that
// is no longer open that cannot be done, and the card is the picture at once,
// said 'overflow'.
//
// And before the code is ready, only what the wire's own reader takes
// (readReplicaDown) is held or moves the deadline: anything else is dropped.
import { describe, expect, it } from 'vitest'
import { REPLICA_MOUNT_MS } from '../src/renderer/src/replica/replica-run'
import { runRig, ticks } from './support/replica-run-rig'
import { chunksOf, drawnDocs, drawnTexts, genFrom, hello, kinds, mut, sentOf } from './support/replica-run-messages'

describe('a hold that overflows is never drawn: the gen is asked for again, once', () => {
  it('dropped changes: nothing held is drawn; one rresync; the Mac’s answer is drawn with its changes, in order', async () => {
    const r = runRig({ held: true, earlyLimits: { messages: 4 } })
    for (const message of [...genFrom(1, 'one'), mut(1, 1, 'a'), mut(1, 2, 'b'), mut(1, 3, 'c')]) r.receive(message)
    r.ready()
    await ticks()
    expect(r.drawn).toEqual([])
    expect(r.phases).toEqual([])
    expect(sentOf(r, 'rresync')).toEqual([{ t: 'rresync', gen: 1, have: 0 }])
    for (const message of [...genFrom(1, 'one'), mut(1, 1, 'a'), mut(1, 2, 'b'), mut(1, 3, 'c')]) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native 1'])
    expect(drawnDocs(r)).toEqual(['one'])
    expect(drawnTexts(r)).toEqual(['a', 'b', 'c'])
    expect(sentOf(r, 'rresync')).toHaveLength(1)
  })

  it('an incomplete snapshot (the payload bound): no part of it is drawn; one rresync; the answer is drawn whole', async () => {
    const r = runRig({ held: true, earlyLimits: { payload: 60_000 } })
    const big = 'z'.repeat(100_000)
    const chunks = chunksOf(1, big)
    expect(chunks.length).toBeGreaterThan(2)
    for (const message of [hello(1), ...chunks]) r.receive(message)
    r.ready()
    await ticks()
    expect(r.drawn).toEqual([])
    expect(sentOf(r, 'rresync')).toEqual([{ t: 'rresync', gen: 1, have: 0 }])
    for (const message of genFrom(1, big)) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native 1'])
    expect(drawnDocs(r)).toEqual([big])
  })

  it('a late gen change while the code loads: nothing of either gen held is drawn; the rresync names the newest gen; its answer is drawn', async () => {
    const r = runRig({ held: true, earlyLimits: { messages: 3 } })
    for (const message of [...genFrom(1, 'one'), mut(1, 1, 'a'), mut(1, 2, 'b'), ...genFrom(2, 'two')]) r.receive(message)
    r.ready()
    await ticks()
    expect(r.drawn).toEqual([])
    expect(sentOf(r, 'rresync')).toEqual([{ t: 'rresync', gen: 2, have: 0 }])
    for (const message of genFrom(2, 'two')) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native 2'])
    expect(drawnDocs(r)).toEqual(['two'])
  })

  it('in flight after the rresync: the tail of the lost gen is not drawn; a newer gen whole is; the answer redraws it; still one rresync', async () => {
    const r = runRig({ held: true, earlyLimits: { messages: 2 } })
    const one = chunksOf(1, 'one')
    for (const message of [hello(1), ...one, mut(1, 1, 'a'), mut(1, 2, 'b')]) r.receive(message)
    r.ready()
    await ticks()
    // Sent by the Mac before it heard the rresync: the rest of gen 1, without its hello.
    for (const message of [...one, mut(1, 3, 'c')]) r.receive(message)
    await ticks()
    expect(r.drawn).toEqual([])
    expect(r.phases).toEqual([])
    // The page moved on: gen 2, whole, then the Mac's answer to the rresync (gen 2 from its start).
    for (const message of [...genFrom(2, 'two'), ...genFrom(2, 'two')]) r.receive(message)
    await ticks()
    expect(drawnDocs(r)).toEqual(['two', 'two'])
    expect(drawnTexts(r)).toEqual([])
    expect(kinds(r).every((kind) => kind === 'native 2')).toBe(true)
    expect(sentOf(r, 'rresync')).toHaveLength(1)
  })

  it('exactly once: an answer that never completes is not asked for again; the card is the picture once the line is silent', async () => {
    const r = runRig({ held: true, earlyLimits: { messages: 2 } })
    for (const message of [...genFrom(1, 'z'.repeat(100_000)), mut(1, 1, 'a')]) r.receive(message)
    r.ready()
    await ticks()
    const [first] = chunksOf(1, 'z'.repeat(100_000))
    for (const message of [hello(1), first]) r.receive(message)
    r.clock.advance(REPLICA_MOUNT_MS)
    expect(kinds(r)).toEqual(['picture timeout'])
    expect(r.drawn).toEqual([])
    expect(sentOf(r, 'rresync')).toHaveLength(1)
  })

  it('a line no longer open when the code is ready: the gen cannot be asked for, so the picture at once, said overflow', async () => {
    const r = runRig({ held: true, earlyLimits: { messages: 2 } })
    for (const message of genFrom(1, 'z'.repeat(100_000))) r.receive(message)
    r.socket().readyState = 2
    r.ready()
    await ticks()
    expect(kinds(r)).toEqual(['picture overflow'])
    expect(r.socket().sent).toEqual([])
    expect(r.drawn).toEqual([])
    expect(r.closedLines).toEqual([])
  })

  it('a hold that did not overflow asks nothing again', async () => {
    const r = runRig({ held: true })
    for (const message of [...genFrom(1, 'one'), mut(1, 1, 'a')]) r.receive(message)
    r.ready()
    await ticks()
    expect(kinds(r)).toEqual(['native 1'])
    expect(sentOf(r, 'rresync')).toEqual([])
  })
})

describe('before the code is ready, only what the wire reads is held or moves the deadline', () => {
  const junk = (r: ReturnType<typeof runRig>): void => {
    r.socket().onmessage?.({ data: 'not json' })
    r.socket().onmessage?.({ data: 'null' })
    r.receive({ t: 'nope', gen: 1 })
    r.receive({ t: 'rhello', v: 2, gen: 1, title: 'p', vw: 390, vh: 700 })
    r.receive({ t: 'rmut', gen: -1, seq: 1, ops: '[]' })
    r.receive({ t: 'rtile', gen: 1, id: 5, seq: 1, w: 10, h: 10, data: 'AA==' })
  }

  it('junk on a silent line does not turn its silence bound into the code’s: the picture at the bound from the dial', async () => {
    const r = runRig({ held: true })
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    junk(r)
    r.clock.advance(1)
    expect(kinds(r)).toEqual(['picture timeout'])
  })

  it('junk is not held: it neither fills the hold nor is drawn', async () => {
    const r = runRig({ held: true, earlyLimits: { messages: 2 } })
    for (let n = 0; n < 5; n += 1) junk(r)
    for (const message of genFrom(1, 'one')) r.receive(message)
    r.ready()
    await ticks()
    expect(kinds(r)).toEqual(['native 1'])
    expect(sentOf(r, 'rresync')).toEqual([])
  })
})
