/**
 * THE MAC'S DOCUMENT SCROLLS, TAKEN OUT OF ITS CHANGE BATCHES BEFORE RRWEB DRAWS THEM.
 *
 * The phone scrolls its copy natively under the finger and sends where it went
 * (rscroll, replica-scroll.ts); the Mac scrolls the real page there, and that
 * scroll comes back as a recorded change a round trip later. A finger moving
 * the page sends a position every 50 ms, so what comes back mid-drag is an
 * EARLIER position of the same drag: drawing it pulls the page back under the
 * finger, again and again (owner, 2026-11-30 and 2026-12-01: 划不动). So:
 *
 *   ECHO     a document scroll at a position this copy sent within ECHO_MS
 *            (within ECHO_PX) is the copy's own, and is not drawn;
 *   THE MAC  any other is the Mac's own (an agent scrolling the card) and is
 *            drawn, but by the run, at once (scrollCopyTo), never by rrweb:
 *            rrweb scrolls a live copy with behavior "smooth", so the position
 *            read right after a batch was where the animation started, and the
 *            animation's own scroll events went back to the Mac as the finger's;
 *   LAST     only the batch's last document scroll counts: it is where the Mac
 *            ended. If that one is the finger's echo, nothing is drawn.
 *
 * An element's own scroll (an inner scroller) is rrweb's to draw: the finger's
 * intents name only the document (rscroll id 0).
 */
import type { RecordedEvent } from './replica-apply'
import type { ScrollPoint } from './replica-scroll'

export const ECHO_MS = 600
export const ECHO_PX = 2

const INCREMENTAL = 3
const SCROLL = 3
const FULL_SNAPSHOT = 2

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The position a recorded change scrolls the copy's document to; null for anything else. */
export function documentScrollOf(event: RecordedEvent, isDocument: (id: number) => boolean): ScrollPoint | null {
  if (event.type !== INCREMENTAL) return null
  const data = event.data as { source?: unknown; id?: unknown; x?: unknown; y?: unknown } | undefined
  if (data?.source !== SCROLL || !finite(data.id) || !isDocument(data.id)) return null
  const x = data.x === undefined ? 0 : data.x
  if (!finite(x) || !finite(data.y)) return null
  return { x, y: data.y }
}

const echoes = (at: ScrollPoint, sent: readonly ScrollPoint[]): boolean =>
  sent.some((one) => Math.abs(one.x - at.x) <= ECHO_PX && Math.abs(one.y - at.y) <= ECHO_PX)

export interface SplitScroll {
  /** The batch without its document scrolls: rrweb's to draw. */
  readonly events: readonly RecordedEvent[]
  /** Where the run puts the document at once, or null (none, or the finger's own echo). */
  readonly scroll: ScrollPoint | null
}

/** Split a batch: `sent` is every position this copy sent within ECHO_MS (ScrollPump.recent). */
export function splitDocumentScroll(events: readonly RecordedEvent[], isDocument: (id: number) => boolean, sent: readonly ScrollPoint[]): SplitScroll {
  const scrolls = events.map((event) => documentScrollOf(event, isDocument))
  const last = scrolls.filter((at): at is ScrollPoint => at !== null).at(-1) ?? null
  return {
    events: events.filter((_, index) => scrolls[index] === null),
    scroll: last === null || echoes(last, sent) ? null : last
  }
}

/** Where the Mac's page was scrolled when its full snapshot was taken; null when the snapshot does not say. */
export function initialOffsetOf(events: readonly RecordedEvent[]): ScrollPoint | null {
  const full = events.find((event) => event.type === FULL_SNAPSHOT)
  const offset = (full?.data as { initialOffset?: { left?: unknown; top?: unknown } } | undefined)?.initialOffset
  if (!offset || !finite(offset.left) || !finite(offset.top)) return null
  return { x: offset.left, y: offset.top }
}
