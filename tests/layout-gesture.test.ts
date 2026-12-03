// The phone's finger: 8 px slop, local vertical scroll, sideways and taps to the Mac, ROIs always to the Mac,
// prediction of a dragged element reconciled by the echo (renderer/src/layout/layout-gesture.ts).
import { describe, expect, it } from 'vitest'
import { createGestureMachine, LAYOUT_SLOP, type GestureSurface, type PointerSample } from '../src/renderer/src/layout/layout-gesture'
import type { LayoutUp } from '../src/shared/layout-wire'

function rig(options: { roi?: boolean; drag?: boolean } = {}) {
  const sent: LayoutUp[] = []
  let scrollY = 100
  let seq = 0
  const frames: (() => void)[] = []
  const predictions: { nids: ReadonlySet<number> | null; dx: number }[] = []
  let scrolledFinal = 0
  const surface: GestureSurface = {
    zoom: () => 1,
    scrollY: () => scrollY,
    scrollTo: (y) => void (scrollY = y),
    docPoint: (s) => ({ x: s.clientX, y: s.clientY + scrollY }),
    roiAt: (p) => (options.roi && p.x < 100 ? { nid: 9, rect: [0, 0, 100, 1000] } : null),
    hit: () => null,
    dragGroup: () => (options.drag ? { nids: new Set([5]), box: [150, 0, 40, 40], track: [150, 0, 300, 40], top: 5 } : null),
    entryBox: () => [150, 0, 40, 40],
    predict: (nids, dx) => void predictions.push({ nids, dx }),
    send: (m) => void sent.push(m),
    nextSeq: () => (seq += 1),
    frame: (run) => {
      frames.push(run)
      return () => void frames.splice(frames.indexOf(run), 1)
    },
    later: () => () => undefined,
    scrolled: (final) => void (final && (scrolledFinal += 1))
  }
  const machine = createGestureMachine(surface)
  const at = (x: number, y: number, t: number): PointerSample => ({ clientX: x, clientY: y, timeStamp: t })
  return { machine, sent, at, frames, predictions, scrollY: () => scrollY, scrolledFinal: () => scrolledFinal }
}

describe('the slop decides', () => {
  it('a touch down goes at once; a tap within the slop is down + up at the down point', () => {
    const r = rig()
    r.machine.down(r.at(200, 50, 1000), 'touch')
    expect(r.sent[0]).toMatchObject({ t: 'ldown', kind: 'touch', x: 200, y: 150, sy: 100 })
    r.machine.move(r.at(203, 53, 1010), [])
    const end = r.machine.up(r.at(203, 53, 1080), false)
    expect(end).toMatchObject({ kind: 'tap' })
    expect(r.sent.map((m) => m.t)).toEqual(['ldown', 'lup'])
    expect(r.sent[1]).toMatchObject({ x: 200, y: 150, t0: 80 })
  })

  it('a vertical drag past the slop scrolls here and cancels the touch on the Mac', () => {
    const r = rig()
    r.machine.down(r.at(200, 300, 0), 'touch')
    r.machine.move(r.at(201, 300 - LAYOUT_SLOP - 2, 16), [])
    r.machine.move(r.at(201, 200, 32), [])
    expect(r.scrollY()).toBe(200)
    expect(r.machine.up(r.at(201, 200, 48), false)).toEqual({ kind: 'scroll' })
    expect(r.sent.map((m) => m.t)).toEqual(['ldown', 'lcancel'])
    expect(r.scrolledFinal()).toBe(1)
  })

  it('a sideways drag is input: moves batched per frame with their own times', () => {
    const r = rig()
    r.machine.down(r.at(200, 50, 0), 'touch')
    r.machine.move(r.at(212, 50, 16), [r.at(206, 50, 8), r.at(212, 50, 16)])
    r.machine.move(r.at(220, 50, 32), [])
    expect(r.frames).toHaveLength(1)
    r.frames[0]()
    const move = r.sent.find((m) => m.t === 'lmove')
    expect(move && move.t === 'lmove' ? move.pts.map((p) => [p.t, p.x]) : null).toEqual([[8, 206], [16, 212], [32, 220]])
    expect(r.machine.up(r.at(220, 50, 40), false)).toMatchObject({ kind: 'input' })
  })

  it('a mouse down is held until it is known not to be a scroll', () => {
    const r = rig()
    r.machine.down(r.at(200, 50, 0), 'mouse')
    expect(r.sent).toEqual([])
    r.machine.up(r.at(200, 50, 50), false)
    expect(r.sent.map((m) => m.t)).toEqual(['ldown', 'lup'])
  })

  it('any gesture that starts in an ROI goes to the Mac, vertical ones too, with lnear on and off', () => {
    const r = rig({ roi: true })
    r.machine.down(r.at(50, 300, 0), 'touch')
    r.machine.move(r.at(50, 200, 16), [])
    r.frames[0]?.()
    r.machine.up(r.at(50, 200, 32), false)
    expect(r.sent.map((m) => m.t)).toEqual(['lnear', 'ldown', 'lmove', 'lnear', 'lup'])
    expect(r.scrollY()).toBe(100)
  })
})

describe('drag prediction', () => {
  it('a draggable element follows the finger locally, clamped to its track, then waits for the echo', () => {
    const r = rig({ drag: true })
    r.machine.down(r.at(160, 10, 0), 'touch')
    r.machine.move(r.at(180, 10, 16), [])
    expect(r.machine.dragging()).toBe(true)
    expect(r.predictions.at(-1)).toEqual({ nids: new Set([5]), dx: 20 })
    r.machine.move(r.at(1000, 10, 32), [])
    expect(r.predictions.at(-1)?.dx).toBe(260)
    const end = r.machine.up(r.at(1000, 10, 48), false)
    r.machine.settle(end && 'seq' in end ? end.seq : 0)
    expect(r.predictions.at(-1)).toEqual({ nids: null, dx: 0 })
  })
})
