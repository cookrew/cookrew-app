/**
 * WHAT A LAYOUT RUN MEASURES ON THE PHONE'S OWN CLOCK (layout-run.ts keeps one).
 *
 * An input waits (by its seq) for the first update whose echo includes it,
 * then for the frame that draws that update: input → drawn. Drags are timed
 * both ways (the predicted move drawn, and how old the Mac-confirmed position
 * is when it is drawn); ROI frames by decode and draw age; bytes per message
 * kind. Every series is bounded (LAYOUT_MARKS_MAX, the newest kept). Nothing
 * here leaves the phone: it is for the badge's tests and the bench.
 */

export const LAYOUT_MARKS_MAX = 500

export type MarkKind = 'tap' | 'tapField' | 'type' | 'dragLocal' | 'dragConfirmed'

export interface LayoutStats {
  readonly tap: number[]
  readonly tapField: number[]
  readonly type: number[]
  readonly dragLocal: number[]
  readonly dragConfirmed: number[]
  /** ROI chunk arrived → decoded frame, and decoded → drawn. */
  readonly roiDecode: number[]
  readonly roiDraw: number[]
  readonly applyMs: number[]
  readonly bytes: { list: number; delta: number; img: number; video: number; other: number }
  lists: number
  deltas: number
  resyncs: number
}

export interface LayoutMarks {
  readonly stats: LayoutStats
  /** An input that should show: timed from `at` to the frame that draws the update echoing `seq`. */
  wait(kind: MarkKind, seq: number, at: number): void
  /** A drawn-next-frame mark (a predicted drag move). */
  next(kind: MarkKind, at: number): void
  /** An update echoing `echo` was applied: its waiting inputs are timed at the next frame. */
  settle(echo: number): void
  /** A frame was drawn at `at`. */
  drawn(at: number): void
  push(series: number[], value: number): void
}

export function createLayoutMarks(): LayoutMarks {
  const stats: LayoutStats = {
    tap: [],
    tapField: [],
    type: [],
    dragLocal: [],
    dragConfirmed: [],
    roiDecode: [],
    roiDraw: [],
    applyMs: [],
    bytes: { list: 0, delta: 0, img: 0, video: 0, other: 0 },
    lists: 0,
    deltas: 0,
    resyncs: 0
  }
  let waiting: { kind: MarkKind; seq: number; at: number }[] = []
  let due: { kind: MarkKind; at: number }[] = []

  const push = (series: number[], value: number): void => {
    series.push(Math.round(value * 10) / 10)
    if (series.length > LAYOUT_MARKS_MAX) series.splice(0, series.length - LAYOUT_MARKS_MAX)
  }

  return {
    stats,
    push,
    wait(kind, seq, at) {
      waiting = [...waiting.slice(-LAYOUT_MARKS_MAX), { kind, seq, at }]
    },
    next(kind, at) {
      due = [...due.slice(-LAYOUT_MARKS_MAX), { kind, at }]
    },
    settle(echo) {
      const ready = waiting.filter((one) => one.seq <= echo)
      if (ready.length === 0) return
      waiting = waiting.filter((one) => one.seq > echo)
      due = [...due, ...ready.map(({ kind, at }) => ({ kind, at }))]
    },
    drawn(at) {
      for (const one of due) push(stats[one.kind], at - one.at)
      due = []
    }
  }
}
