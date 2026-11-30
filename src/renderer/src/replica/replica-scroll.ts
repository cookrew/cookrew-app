/**
 * THE PHONE'S SCROLL, SENT TO THE MAC AS AN INTENT (rscroll{gen, id:0, x, y}).
 *
 * The copy scrolls natively under the finger; the Mac's real tab follows. A
 * scroll event can fire many times a frame, so one read is made per animation
 * frame, and sends are spaced at least REPLICA_SCROLL_GAP_MS apart (20 a
 * second, the design's rate, and the Mac's own limit: main/replica/replica-viewer.ts).
 * The position at the end of a gap is always sent, so the Mac ends where the
 * finger did.
 *
 * The Mac's own changes scroll the copy too (an agent scrolls the real tab, a
 * recorded scroll is applied): such a position is noted as the Mac's, and the
 * scroll events it causes are not sent back. Within 1 px counts as the same,
 * since a phone's fractional scroll offsets round either way.
 */

export const REPLICA_SCROLL_GAP_MS = 50
const ECHO_PX = 1

export interface ScrollPoint {
  readonly x: number
  readonly y: number
}

export interface ScrollPumpDeps {
  /** Where the copy's document is scrolled now; null when there is no copy. */
  read(): ScrollPoint | null
  send(x: number, y: number): void
  now(): number
  frame(run: () => void): unknown
  cancelFrame(handle: unknown): void
  later(run: () => void, ms: number): unknown
  cancelLater(handle: unknown): void
}

export interface ScrollPump {
  /** The copy scrolled (its scroll event). */
  poke(): void
  /** The Mac put the copy here. */
  noteRemote(x: number, y: number): void
  /**
   * Did this copy send a scroll of its own within `ms`? While it did, an incoming
   * scroll change is the Mac's echo of the finger: drawing it back would move the
   * page under the finger a moment after it was dragged (owner, 2026-11-30).
   */
  ownRecently(ms: number): boolean
  /** The position this copy last sent, if it sent one. */
  last(): ScrollPoint | null
  dispose(): void
}

/** The document's own scroll offset (its scrolling element), in whole pixels. */
export function documentScroll(doc: Document | null | undefined): ScrollPoint | null {
  if (!doc) return null
  const element = doc.scrollingElement ?? doc.documentElement
  if (!element) return null
  return { x: Math.round(element.scrollLeft), y: Math.round(element.scrollTop) }
}

const near = (a: ScrollPoint | null, b: ScrollPoint): boolean =>
  a !== null && Math.abs(a.x - b.x) <= ECHO_PX && Math.abs(a.y - b.y) <= ECHO_PX

export function createScrollPump(deps: ScrollPumpDeps): ScrollPump {
  let frame: unknown = null
  let timer: unknown = null
  let lastSent: ScrollPoint | null = null
  let lastSentAt = Number.NEGATIVE_INFINITY
  let remote: ScrollPoint | null = null
  let disposed = false

  const sendNow = (): void => {
    timer = null
    if (disposed) return
    const at = deps.read()
    if (at === null) return
    if (lastSent !== null && lastSent.x === at.x && lastSent.y === at.y) return
    if (near(remote, at)) return
    lastSent = at
    lastSentAt = deps.now()
    deps.send(at.x, at.y)
  }

  const onFrame = (): void => {
    frame = null
    if (disposed || timer !== null) return
    const wait = lastSentAt + REPLICA_SCROLL_GAP_MS - deps.now()
    if (wait <= 0) sendNow()
    else timer = deps.later(sendNow, wait)
  }

  return {
    poke: () => {
      if (disposed || frame !== null) return
      frame = deps.frame(onFrame)
    },
    noteRemote: (x, y) => {
      remote = { x, y }
    },
    ownRecently: (ms) => deps.now() - lastSentAt < ms,
    last: () => lastSent,
    dispose: () => {
      disposed = true
      if (frame !== null) deps.cancelFrame(frame)
      if (timer !== null) deps.cancelLater(timer)
      frame = null
      timer = null
    }
  }
}
