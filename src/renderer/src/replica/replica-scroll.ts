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
 * since a phone's fractional scroll offsets round either way. The note lasts
 * until the finger sends a position of its own: after that, coming back to the
 * Mac's old position is a move like any other.
 *
 * Every position sent is remembered for a while (recent): what comes back
 * from the Mac at one of them is the finger's own echo (replica-scroll-echo.ts).
 */

export const REPLICA_SCROLL_GAP_MS = 50
const ECHO_PX = 1
/** How long a sent position is remembered, and at most how many: far past any echo window. */
const SENT_KEEP_MS = 5000
const SENT_KEEP_MAX = 128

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
   * Every position this copy sent within the last `ms`, oldest first. What comes
   * back from the Mac at one of them is the finger's own echo: drawing it would
   * move the page under the finger (owner, 2026-11-30 and 2026-12-01).
   */
  recent(ms: number): readonly ScrollPoint[]
  dispose(): void
}

/** The document's own scroll offset (its scrolling element), in whole pixels. */
export function documentScroll(doc: Document | null | undefined): ScrollPoint | null {
  if (!doc) return null
  const element = doc.scrollingElement ?? doc.documentElement
  if (!element) return null
  return { x: Math.round(element.scrollLeft), y: Math.round(element.scrollTop) }
}

/**
 * Put the copy's document at `to` at once. "instant", not the default: a copied
 * page's own `scroll-behavior: smooth` would otherwise animate it, and the
 * position read right after would be where it started, not where it is going.
 */
export function scrollCopyTo(doc: Document | null | undefined, to: ScrollPoint): void {
  const element = doc ? (doc.scrollingElement ?? doc.documentElement) : null
  if (typeof element?.scrollTo !== 'function') return
  element.scrollTo({ left: to.x, top: to.y, behavior: 'instant' })
}

const near = (a: ScrollPoint | null, b: ScrollPoint): boolean =>
  a !== null && Math.abs(a.x - b.x) <= ECHO_PX && Math.abs(a.y - b.y) <= ECHO_PX

interface Sent extends ScrollPoint {
  readonly at: number
}

export function createScrollPump(deps: ScrollPumpDeps): ScrollPump {
  let frame: unknown = null
  let timer: unknown = null
  let lastSent: ScrollPoint | null = null
  let lastSentAt = Number.NEGATIVE_INFINITY
  let sent: readonly Sent[] = []
  let remote: ScrollPoint | null = null
  let disposed = false

  const sendNow = (): void => {
    timer = null
    if (disposed) return
    const at = deps.read()
    if (at === null) return
    if (lastSent !== null && lastSent.x === at.x && lastSent.y === at.y) return
    if (near(remote, at)) return
    const now = deps.now()
    lastSent = at
    lastSentAt = now
    remote = null
    sent = [...sent.filter((one) => now - one.at < SENT_KEEP_MS).slice(-(SENT_KEEP_MAX - 1)), { x: at.x, y: at.y, at: now }]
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
      // The Mac moved the page off the finger's last position: going back there is a move to send.
      lastSent = null
    },
    recent: (ms) => {
      const now = deps.now()
      return sent.filter((one) => now - one.at < ms).map(({ x, y }) => ({ x, y }))
    },
    dispose: () => {
      disposed = true
      if (frame !== null) deps.cancelFrame(frame)
      if (timer !== null) deps.cancelLater(timer)
      frame = null
      timer = null
    }
  }
}
