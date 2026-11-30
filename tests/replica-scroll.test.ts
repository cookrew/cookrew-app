// THE PHONE'S SCROLL, AS AN INTENT FOR THE MAC (replica/replica-scroll.ts).
//
// The replica scrolls natively on the phone; where it ended up goes back to the
// Mac as rscroll{gen, id:0, x, y}, read from the replica document's own
// scrollLeft/scrollTop. Many scroll events in a frame are one read, sends are
// at most 20 a second with the last position always sent, and a position the
// Mac itself just put there (an applied scroll change) is not echoed back.
import { describe, expect, it } from 'vitest'
import { REPLICA_SCROLL_GAP_MS, createScrollPump, documentScroll } from '../src/renderer/src/replica/replica-scroll'

interface Clock {
  now: number
  frames: (() => void)[]
  timers: { at: number; run: () => void; live: boolean }[]
}

function rig(start = { x: 0, y: 0 }): {
  clock: Clock
  position: { x: number; y: number } | null
  sent: { x: number; y: number }[]
  pump: ReturnType<typeof createScrollPump>
  frame(): void
  advance(ms: number): void
} {
  const clock: Clock = { now: 1000, frames: [], timers: [] }
  const state = {
    clock,
    position: start as { x: number; y: number } | null,
    sent: [] as { x: number; y: number }[],
    pump: null as unknown as ReturnType<typeof createScrollPump>,
    frame() {
      const due = clock.frames.splice(0)
      for (const run of due) run()
    },
    advance(ms: number) {
      clock.now += ms
      for (const timer of clock.timers) {
        if (timer.live && timer.at <= clock.now) {
          timer.live = false
          timer.run()
        }
      }
    }
  }
  state.pump = createScrollPump({
    read: () => state.position,
    send: (x, y) => void state.sent.push({ x, y }),
    now: () => clock.now,
    frame: (run) => {
      clock.frames.push(run)
      return clock.frames.length
    },
    cancelFrame: () => void clock.frames.splice(0),
    later: (run, ms) => {
      const timer = { at: clock.now + ms, run, live: true }
      clock.timers.push(timer)
      return timer
    },
    cancelLater: (timer) => void ((timer as { live: boolean }).live = false)
  })
  return state
}

describe('coalescing', () => {
  it('is at most 20 a second', () => {
    expect(REPLICA_SCROLL_GAP_MS).toBe(50)
  })

  it('many scroll events in one frame are one read and one send, of where the page is at the frame', () => {
    const r = rig()
    r.position = { x: 0, y: 10 }
    r.pump.poke()
    r.position = { x: 0, y: 20 }
    r.pump.poke()
    r.position = { x: 0, y: 30 }
    r.pump.poke()
    expect(r.sent).toEqual([])
    expect(r.clock.frames).toHaveLength(1)
    r.frame()
    expect(r.sent).toEqual([{ x: 0, y: 30 }])
  })

  it('a frame inside the gap waits, and the position at the end of the gap is sent', () => {
    const r = rig()
    r.position = { x: 0, y: 100 }
    r.pump.poke()
    r.frame()
    r.advance(16)
    r.position = { x: 0, y: 140 }
    r.pump.poke()
    r.frame()
    expect(r.sent).toEqual([{ x: 0, y: 100 }])
    r.advance(16)
    r.position = { x: 0, y: 180 }
    r.pump.poke()
    r.frame()
    expect(r.sent).toHaveLength(1)
    r.advance(18)
    expect(r.sent).toEqual([{ x: 0, y: 100 }, { x: 0, y: 180 }])
  })

  it('a steady fling at 60 frames a second is sent at no more than 20 a second, ending where it stopped', () => {
    const r = rig()
    for (let frame = 1; frame <= 60; frame += 1) {
      r.position = { x: 0, y: frame * 10 }
      r.pump.poke()
      r.frame()
      r.advance(1000 / 60)
    }
    r.advance(100)
    expect(r.sent.length).toBeLessThanOrEqual(21)
    expect(r.sent.length).toBeGreaterThanOrEqual(15)
    expect(r.sent.at(-1)).toEqual({ x: 0, y: 600 })
  })

  it('the same position twice is not sent twice', () => {
    const r = rig()
    r.position = { x: 0, y: 50 }
    r.pump.poke()
    r.frame()
    r.advance(100)
    r.pump.poke()
    r.frame()
    expect(r.sent).toEqual([{ x: 0, y: 50 }])
  })

  it('no document to read sends nothing', () => {
    const r = rig()
    r.position = null
    r.pump.poke()
    r.frame()
    expect(r.sent).toEqual([])
  })
})

describe('echo', () => {
  it('a position the Mac put there (within 1 px) is not sent back', () => {
    const r = rig()
    r.pump.noteRemote(0, 600)
    r.position = { x: 0, y: 601 }
    r.pump.poke()
    r.frame()
    expect(r.sent).toEqual([])
    r.advance(100)
    r.position = { x: 0, y: 640 }
    r.pump.poke()
    r.frame()
    expect(r.sent).toEqual([{ x: 0, y: 640 }])
  })
})

describe('dispose', () => {
  it('drops a pending frame and a pending trailing send', () => {
    const r = rig()
    r.position = { x: 0, y: 10 }
    r.pump.poke()
    r.frame()
    r.position = { x: 0, y: 20 }
    r.pump.poke()
    r.frame()
    r.pump.dispose()
    r.advance(1000)
    r.pump.poke()
    r.frame()
    expect(r.sent).toEqual([{ x: 0, y: 10 }])
  })
})

describe('documentScroll', () => {
  it("reads the document's own scrollLeft/scrollTop, rounded", () => {
    const doc = { scrollingElement: { scrollLeft: 0.4, scrollTop: 6000.6 } } as unknown as Document
    expect(documentScroll(doc)).toEqual({ x: 0, y: 6001 })
  })

  it('falls back to the root element, and is null with no document', () => {
    const doc = { scrollingElement: null, documentElement: { scrollLeft: 3, scrollTop: 4 } } as unknown as Document
    expect(documentScroll(doc)).toEqual({ x: 3, y: 4 })
    expect(documentScroll(null)).toBeNull()
  })
})
