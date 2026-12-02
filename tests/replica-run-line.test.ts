// ONE REPLICA RUN: THE FINGER'S SCROLL, AND A CARD THAT IS NEVER BLANK (replica/replica-run.ts).
//
// Owner, 2026-12-01, after 0.6.104:
//   划不动   the copy could not be scrolled: every position the finger sent came
//            back from the Mac a round trip later and was drawn, pulling the page
//            back under the finger. Only the echo of the LAST position was
//            dropped; the run now drops the echo of every position it sent within
//            600 ms (2 px), and applies a Mac scroll of its own at once.
//   黑屏或白屏 a replica that stayed loading (the Mac's switch off, a line that never
//            opened or never said hello) left an empty card. Now a copy not drawn
//            within REPLICA_MOUNT_MS of the run starting, or a line that fails or
//            closes before one is drawn, is the picture at once, and says why.
import { describe, expect, it } from 'vitest'
import { snapshotChunks } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { REPLICA_LOAD_MS, REPLICA_MOUNT_MS } from '../src/renderer/src/replica/replica-run'
import { DOC_ID, runRig, ticks, type RunRig } from './support/replica-run-rig'

const META = { type: 4, timestamp: 1, data: { href: '', width: 390, height: 700 } }
const full = (top = 0): object => ({ type: 2, timestamp: 1, data: { node: { type: 0, id: DOC_ID, childNodes: [] }, initialOffset: { left: 0, top } } })
const hello = (gen: number, extra: object = {}): object => ({ t: 'rhello', v: 1, gen, title: 'p', vw: 390, vh: 700, ...extra })
const docScroll = (y: number): RecordedEvent => ({ type: 3, timestamp: 2, data: { source: 3, id: DOC_ID, x: 0, y } })
const text: RecordedEvent = { type: 3, timestamp: 2, data: { source: 0, texts: [{ id: 9, value: 'x' }], attributes: [], removes: [], adds: [] } }

async function mounted(top = 0): Promise<RunRig & { mut(ops: RecordedEvent[]): Promise<void> }> {
  const r = runRig()
  await ticks()
  for (const message of [hello(1), ...snapshotChunks(1, JSON.stringify([META, full(top)]))]) r.receive(message)
  await ticks()
  let seq = 0
  return Object.assign(r, {
    mut: async (ops: RecordedEvent[]): Promise<void> => {
      seq += 1
      r.receive({ t: 'rmut', gen: 1, seq, ops: JSON.stringify(ops) })
      await ticks()
    }
  })
}

const scrollsSent = (r: RunRig): { y: number }[] => r.socket().sent.filter((m) => m.t === 'rscroll') as { y: number }[]
const drawnScrolls = (r: RunRig): RecordedEvent[] => r.drawn.filter((e) => e.type === 3 && (e.data as { source?: number }).source === 3)

/** The finger drags the copy to `y`, its frame runs, and time moves past the send gap. */
const drag = (r: RunRig, y: number): void => {
  r.docs[0].fingerTo(y)
  r.frame()
  r.clock.advance(100)
}

describe('the finger scrolls the copy', () => {
  it('a scroll in the copy sends where the copy is, for the gen on screen', async () => {
    const r = await mounted()
    drag(r, 1234)
    expect(r.socket().sent.filter((m) => m.t === 'rscroll')).toEqual([{ t: 'rscroll', gen: 1, id: 0, x: 0, y: 1234 }])
  })

  it("the Mac's echo of that position is not drawn, and the copy keeps the finger's position", async () => {
    const r = await mounted()
    drag(r, 1234)
    r.docs[0].scrollingElement.scrollTop = 1300
    await r.mut([docScroll(1234)])
    expect(r.docs[0].y()).toBe(1300)
    expect(r.docs[0].scrolls).toEqual([{ left: 0, top: 0, behavior: 'instant' }])
    expect(drawnScrolls(r)).toEqual([])
  })

  it('the echo of an EARLIER position of the same gesture is not drawn either', async () => {
    const r = await mounted()
    for (const y of [200, 400, 600]) drag(r, y)
    expect(scrollsSent(r).map((m) => m.y)).toEqual([200, 400, 600])
    await r.mut([docScroll(200)])
    await r.mut([docScroll(401)])
    expect(r.docs[0].y()).toBe(600)
    expect(drawnScrolls(r)).toEqual([])
  })

  it('a Mac scroll at a position the finger did not send moves the copy at once, and is not sent back', async () => {
    const r = await mounted()
    drag(r, 400)
    await r.mut([text, docScroll(1500)])
    expect(r.docs[0].y()).toBe(1500)
    expect(r.docs[0].scrolls.at(-1)).toEqual({ left: 0, top: 1500, behavior: 'instant' })
    // rrweb never gets it: it would scroll a live copy smoothly, and the run would read where it started.
    expect(drawnScrolls(r)).toEqual([])
    expect(r.drawn.at(-1)).toEqual(text)
    r.docs[0].fire('scroll', r.docs[0] as never)
    r.frame()
    r.clock.advance(100)
    expect(scrollsSent(r).map((m) => m.y)).toEqual([400])
  })

  it('once the finger has been still for 600 ms, a Mac scroll to a position it once sent is applied', async () => {
    const r = await mounted()
    drag(r, 400)
    drag(r, 800)
    r.clock.advance(700)
    await r.mut([docScroll(400)])
    expect(r.docs[0].y()).toBe(400)
  })

  it('a batch without a scroll does not hide where the finger is from the Mac', async () => {
    const r = await mounted()
    // The finger moved the copy; its frame has not run yet when the Mac's change arrives.
    r.docs[0].fingerTo(700)
    await r.mut([text])
    r.frame()
    r.clock.advance(100)
    expect(scrollsSent(r).map((m) => m.y)).toEqual([700])
  })

  it("the snapshot's own position is put on the copy at once, and is not sent back", async () => {
    const r = await mounted(2400)
    expect(r.docs[0].scrolls).toEqual([{ left: 0, top: 2400, behavior: 'instant' }])
    r.docs[0].fire('scroll', r.docs[0] as never)
    r.frame()
    r.clock.advance(100)
    expect(scrollsSent(r)).toEqual([])
  })
})

describe('a card is never blank', () => {
  // Owner 2026-12-01: 原生载入超时 on a phone. The bound is SILENCE, not elapsed
  // time: a heavy first snapshot on a slow line arrives in pieces, and every
  // piece restarts it; only a line with nothing arriving falls back.
  it('is bounded at eight silent seconds, and code loading gets its own longer bound', () => {
    expect(REPLICA_MOUNT_MS).toBe(8000)
    expect(REPLICA_LOAD_MS).toBe(20_000)
  })

  // A tile is a picture of a node, not the copy arriving: a mount stuck behind
  // its pictures must still time out on silence.
  it('a line sending only tiles is still silent for the mount bound', async () => {
    const r = runRig()
    await ticks()
    r.receive(hello(1))
    for (let round = 0; round < 4; round += 1) {
      r.clock.advance(REPLICA_MOUNT_MS - 200)
      r.receive({ t: 'rtile', gen: 1, id: 5, seq: round, w: 10, h: 10, data: 'AA==' })
    }
    r.clock.advance(200)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
  })

  // Review 2026-12-02: only what the applier accepts as the copy on its way restarts the bound.
  it('what the applier ignores does not restart the bound: not JSON, not a replica message, an older gen, a change with no snapshot, a repeat chunk', async () => {
    const r = runRig()
    await ticks()
    const parts = snapshotChunks(2, JSON.stringify([META, full(0), { pad: 'p'.repeat(70_000) }]))
    expect(parts.length).toBeGreaterThan(1)
    r.receive(hello(2))
    r.receive(parts[0])
    r.clock.advance(REPLICA_MOUNT_MS - 100)
    r.socket().onmessage?.({ data: 'not json' })
    r.socket().onmessage?.({ data: 'null' })
    r.receive({ t: 'nope', gen: 2 })
    r.receive(hello(1))
    r.receive({ t: 'rmut', gen: 1, seq: 1, ops: JSON.stringify([text]) })
    r.receive(parts[0])
    r.clock.advance(100)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
  })

  it('a snapshot chunk the applier takes restarts the bound', async () => {
    const r = runRig()
    await ticks()
    const parts = snapshotChunks(2, JSON.stringify([META, full(0), { pad: 'p'.repeat(70_000) }]))
    r.receive(hello(2))
    r.clock.advance(REPLICA_MOUNT_MS - 100)
    r.receive(parts[0])
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    expect(r.phases).toEqual([])
    r.clock.advance(1)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
  })

  it('a line that keeps sending is not timed out, however long the snapshot takes', async () => {
    const r = runRig()
    await ticks()
    for (let part = 0; part < 6; part += 1) {
      r.receive(hello(1))
      r.clock.advance(REPLICA_MOUNT_MS - 100)
      expect(r.phases).toEqual([])
    }
    r.clock.advance(REPLICA_MOUNT_MS)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
  })

  it('no copy drawn within the bound: the picture, said why, and the replica line closed', async () => {
    const r = runRig()
    await ticks()
    r.receive(hello(1))
    r.clock.advance(REPLICA_MOUNT_MS - 1)
    expect(r.phases).toEqual([])
    r.clock.advance(1)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
    expect(r.socket().readyState).toBe(3)
    // A fallback is not a dropped line: nothing is dialled again for it.
    expect(r.closedLines).toEqual([])
  })

  it('a copy drawn inside the bound stays native past it', async () => {
    const r = await mounted()
    r.clock.advance(REPLICA_MOUNT_MS * 3)
    expect(r.phases.map((p) => p.kind)).toEqual(['native'])
  })

  // The line opens while the code loads (replica-run-early-line.test.ts): it is the one closed here.
  it('the host or rrweb not ready by their own bound: the picture, the line closed, and no line is opened later', async () => {
    const r = runRig({ held: true })
    await ticks()
    r.clock.advance(REPLICA_LOAD_MS)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
    expect(r.socket().readyState).toBe(3)
    r.ready()
    await ticks()
    expect(r.sockets).toHaveLength(1)
  })

  it('a line that fails before a copy is drawn: the picture at once, said why', async () => {
    const r = runRig()
    await ticks()
    r.socket().fail()
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'refused' }])
    expect(r.closedLines).toEqual([false])
    r.clock.advance(REPLICA_MOUNT_MS)
    expect(r.phases).toHaveLength(1)
  })

  it('a line the Mac closes before a copy is drawn: the same', async () => {
    const r = runRig()
    await ticks()
    r.receive(hello(1))
    r.socket().drop()
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'refused' }])
    expect(r.closedLines).toEqual([false])
  })

  it('a drawn copy that loses its line: the picture, said closed, and the line may be dialled again', async () => {
    const r = await mounted()
    r.socket().drop()
    expect(r.phases.map((p) => (p.kind === 'picture' ? p.reason : p.kind))).toEqual(['native', 'closed'])
    expect(r.closedLines).toEqual([true])
  })

  it('a card closed first says nothing afterwards', async () => {
    const r = runRig()
    await ticks()
    r.run.stop()
    r.clock.advance(REPLICA_MOUNT_MS * 2)
    expect(r.phases).toEqual([])
  })

  it('the bound can be set (a slow test Mac)', async () => {
    const r = runRig({ mountMs: 100 })
    await ticks()
    r.clock.advance(100)
    expect(r.phases).toEqual([{ kind: 'picture', reason: 'timeout' }])
  })
})
