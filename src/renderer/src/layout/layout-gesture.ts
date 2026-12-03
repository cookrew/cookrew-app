/**
 * WHAT A FINGER ON THE LAYOUT VIEW MEANS (pure: the run gives it a surface, the tests a stub).
 *
 * The rules the owner approved on the S24 (layout spike, phone/live2.html):
 *
 *   - LAYOUT_SLOP (8 CSS px) decides. A drag that goes past it mostly
 *     vertically scrolls the copy HERE; the Mac's page follows later (lscroll).
 *   - Sideways past the slop, a tap (never past it), or ANY gesture that
 *     starts inside an ROI (a cross-origin frame, a canvas) goes to the Mac as
 *     the finger did it: down, every move with its own time, up.
 *   - A touch's down is sent at once, so the page sees touchstart as on a
 *     phone; a scroll then cancels it (lcancel). A mouse's down waits until it
 *     is known not to be a scroll.
 *   - Moves are batched once per frame, coalesced points included, each with
 *     `t` = ms since the down on the phone's own clock: the Mac replays them at
 *     that spacing.
 *   - A gesture in an ROI says `lnear` on and off: its video runs at full rate.
 *   - Dragging something the page marks draggable (h === 'd': a move or grab
 *     cursor) moves it HERE at once, clamped to its track, and the prediction is
 *     reconciled with where the Mac had the finger at the last echoed input.
 *
 * Coordinates are the Mac's document CSS px; seq numbers come from the run's
 * one counter so typing and the finger share an order.
 */
import type { LayoutEntry } from '../../../shared/layout-list'
import type { LayoutPoint, LayoutUp } from '../../../shared/layout-wire'
import type { DragGroup, Rect } from './layout-view'

export const LAYOUT_SLOP = 8
/** A prediction left after the finger lifted goes at the latest this long after. */
export const LAYOUT_PREDICT_HOLD_MS = 1500

export interface Pt {
  readonly x: number
  readonly y: number
}

export interface PointerSample {
  readonly clientX: number
  readonly clientY: number
  /** The event's own time (ms, the page clock). */
  readonly timeStamp: number
}

export interface GestureSurface {
  readonly zoom: () => number
  readonly scrollY: () => number
  scrollTo(y: number): void
  /** A client point in the Mac's document CSS px (the local scroll included). */
  docPoint(sample: PointerSample): Pt
  roiAt(p: Pt): { nid: number; rect: Rect } | null
  hit(p: Pt): LayoutEntry | null
  dragGroup(p: Pt): DragGroup | null
  /** The drag group's top entry as the list has it now (its box moves as the Mac confirms). */
  entryBox(nid: number): Rect | null
  predict(nids: ReadonlySet<number> | null, dx: number): void
  send(msg: LayoutUp): void
  nextSeq(): number
  /** Run once on the next display frame; the answer cancels it. */
  frame(run: () => void): () => void
  later(run: () => void, ms: number): () => void
  /** The local scroll moved: the run tells the Mac, throttled. */
  scrolled(final: boolean): void
}

export type GestureEnd =
  | { readonly kind: 'scroll' }
  | { readonly kind: 'tap'; readonly seq: number; readonly hit: LayoutEntry | null; readonly roi: boolean }
  | { readonly kind: 'input'; readonly seq: number }
  | { readonly kind: 'cancel' }

interface Gesture {
  readonly kind: 'touch' | 'mouse'
  readonly t0: number
  readonly cx: number
  readonly cy: number
  readonly s0: number
  readonly p0: Pt
  state: 'pending' | 'scroll' | 'input'
  readonly roi: boolean
  readonly hit: LayoutEntry | null
  downSent: boolean
  downSeq: number
  moved: number
  batch: LayoutPoint[]
  cancelFrame: (() => void) | null
  last: Pt
}

interface Drag {
  readonly nids: ReadonlySet<number>
  readonly track: Rect | null
  readonly top: number
  readonly downSeq: number
  readonly x0: number
  curX: number
}

export interface GestureMachine {
  down(sample: PointerSample, pointerType: string): void
  move(sample: PointerSample, coalesced: readonly PointerSample[]): void
  up(sample: PointerSample, cancelled: boolean): GestureEnd | null
  /** The Mac has applied input up to `echo`: predictions are reconciled. */
  settle(echo: number): void
  /** Is a gesture in progress? */
  active(): boolean
  /** Is a draggable element following the finger (predicted)? */
  dragging(): boolean
}

export function createGestureMachine(surface: GestureSurface): GestureMachine {
  let gesture: Gesture | null = null
  let drag: Drag | null = null
  let afterDrag: { upSeq: number; cancel: () => void } | null = null
  let lastEcho = 0
  /** Where the finger was (x, document px) for each seq sent during a drag. */
  const sentX = new Map<number, number>()

  const note = (seq: number, x: number): void => {
    sentX.set(seq, x)
    if (sentX.size > 512) sentX.delete(sentX.keys().next().value as number)
  }

  function sendDown(g: Gesture, p: Pt): void {
    g.downSeq = surface.nextSeq()
    note(g.downSeq, p.x)
    surface.send({ t: 'ldown', seq: g.downSeq, kind: g.kind, x: p.x, y: p.y, sy: surface.scrollY() })
    g.downSent = true
  }

  function flush(g: Gesture): void {
    g.cancelFrame = null
    if (g.batch.length === 0) return
    surface.send({ t: 'lmove', pts: g.batch })
    g.batch = []
  }

  function predictNow(): void {
    const d = drag
    if (!d) return
    const confirmed = lastEcho >= d.downSeq ? sentX.get(lastEcho) : undefined
    let dx = d.curX - (confirmed ?? d.x0)
    const box = surface.entryBox(d.top)
    if (box && d.track) dx = Math.max(d.track[0] - box[0], Math.min(d.track[0] + d.track[2] - (box[0] + box[2]), dx))
    surface.predict(d.nids, dx)
  }

  return {
    active: () => gesture !== null,
    dragging: () => drag !== null,
    down(sample, pointerType) {
      if (gesture?.cancelFrame) gesture.cancelFrame()
      const p = surface.docPoint(sample)
      const roi = surface.roiAt(p) !== null
      const g: Gesture = {
        kind: pointerType === 'touch' ? 'touch' : 'mouse',
        t0: sample.timeStamp,
        cx: sample.clientX,
        cy: sample.clientY,
        s0: surface.scrollY(),
        p0: p,
        state: roi ? 'input' : 'pending',
        roi,
        hit: surface.hit(p),
        downSent: false,
        downSeq: 0,
        moved: 0,
        batch: [],
        cancelFrame: null,
        last: p
      }
      gesture = g
      if (roi) surface.send({ t: 'lnear', on: true })
      if (g.kind === 'touch' || roi) sendDown(g, p)
    },
    move(sample, coalesced) {
      const g = gesture
      if (!g) return
      g.moved = Math.max(g.moved, Math.hypot(sample.clientX - g.cx, sample.clientY - g.cy))
      if (g.state === 'pending') {
        const dx = Math.abs(sample.clientX - g.cx)
        const dy = Math.abs(sample.clientY - g.cy)
        if (dy > LAYOUT_SLOP && dy > dx) {
          g.state = 'scroll'
          if (g.downSent) surface.send({ t: 'lcancel', seq: surface.nextSeq(), t0: Math.max(0, Math.round(sample.timeStamp - g.t0)), x: g.p0.x, y: g.p0.y })
        } else if (dx > LAYOUT_SLOP) {
          g.state = 'input'
          if (!g.downSent) sendDown(g, g.p0)
          const group = surface.dragGroup(g.p0)
          if (group) {
            afterDrag?.cancel()
            afterDrag = null
            drag = { nids: group.nids, track: group.track, top: group.top, downSeq: g.downSeq, x0: g.p0.x, curX: g.p0.x }
          }
        } else return
      }
      if (g.state === 'scroll') {
        surface.scrollTo(g.s0 - (sample.clientY - g.cy) / surface.zoom())
        surface.scrolled(false)
        return
      }
      for (const one of coalesced.length > 0 ? coalesced : [sample]) {
        const p = surface.docPoint(one)
        const seq = surface.nextSeq()
        note(seq, p.x)
        g.batch.push({ t: Math.max(0, Math.round(one.timeStamp - g.t0)), x: p.x, y: p.y, seq })
        g.last = p
      }
      if (g.batch.length >= 64) flush(g)
      if (!g.cancelFrame) g.cancelFrame = surface.frame(() => flush(g))
      if (drag) {
        drag.curX = g.last.x
        predictNow()
      }
    },
    up(sample, cancelled) {
      const g = gesture
      if (!g) return null
      gesture = null
      if (g.roi) surface.send({ t: 'lnear', on: false })
      if (g.state === 'scroll') {
        surface.scrolled(true)
        return { kind: 'scroll' }
      }
      if (cancelled && g.state === 'pending') {
        g.cancelFrame?.()
        if (g.downSent) surface.send({ t: 'lcancel', seq: surface.nextSeq(), t0: 0, x: g.p0.x, y: g.p0.y })
        return { kind: 'cancel' }
      }
      if (!g.downSent) sendDown(g, g.p0)
      if (g.cancelFrame) {
        g.cancelFrame()
        flush(g)
      }
      const p = g.state === 'pending' ? g.p0 : surface.docPoint(sample)
      const upSeq = surface.nextSeq()
      note(upSeq, p.x)
      surface.send({ t: cancelled ? 'lcancel' : 'lup', seq: upSeq, t0: Math.max(0, Math.round(sample.timeStamp - g.t0)), x: p.x, y: p.y })
      if (drag) {
        drag = null
        const cancel = surface.later(() => {
          if (afterDrag?.upSeq === upSeq) {
            surface.predict(null, 0)
            afterDrag = null
          }
        }, LAYOUT_PREDICT_HOLD_MS)
        afterDrag = { upSeq, cancel }
      }
      if (g.moved <= LAYOUT_SLOP && !cancelled) return { kind: 'tap', seq: upSeq, hit: g.hit, roi: g.roi }
      return { kind: 'input', seq: upSeq }
    },
    settle(echo) {
      if (echo > lastEcho) lastEcho = echo
      if (drag && echo >= drag.downSeq) predictNow()
      if (afterDrag && echo >= afterDrag.upSeq) {
        afterDrag.cancel()
        afterDrag = null
        surface.predict(null, 0)
      }
    }
  }
}
