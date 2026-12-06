/**
 * WHEN A CARD'S REPLICA LINE IS DIALLED AGAIN, AND WHAT THE CARD SHOWS MEANWHILE
 * (use-layout-stream.ts).
 *
 * A copy that was drawn and lost its line is dialled again, further apart each
 * time; a redial that fails before drawing keeps the chain going until it runs
 * out. A FIRST line that never drew a copy is not dialled again on the relay:
 * the Mac's switch is off, or it refused the socket, and dialling would only
 * flap. The DIRECT line is the exception: it died under the card and the relay
 * is still there underneath it, so it is redialled a bounded number of times
 * (directRecoveryWait) and the relay takes over. Otherwise the card stays the
 * picture until it is opened again.
 *
 * NEVER BLANK (owner, 2026-12-01: 黑屏或白屏). The picture is mounted only when
 * the view says picture (LayoutFrame.tsx), so a card that shows it keeps it
 * while a new line is dialled; it goes native only once the new copy is drawn.
 * Anything else waits as loading, which the run bounds (REPLICA_MOUNT_MS).
 */
import type { LayoutView } from './layout-face'

/** How long after a dropped line each new dial waits; past the last, the card stays the picture. */
export const LAYOUT_REDIAL_MS = [1000, 2000, 4000, 8000, 16000] as const

/**
 * How many times a DIRECT line that died before drawing is redialled. The relay is still there underneath it,
 * so one more dial is owed: the plane has usually fallen back by then, and the next facts read the relay. More
 * than a couple would be a link that answers and dies in a loop, which is the picture's business, not a flap.
 */
export const LAYOUT_DIRECT_RECOVERIES = 2

/** The wait before dialling again after `redials` redials, or null for none. */
export function redialWait(redials: number, afterMount: boolean): number | null {
  if (!afterMount && redials === 0) return null
  return LAYOUT_REDIAL_MS[redials] ?? null
}

/** The wait after a direct line that never drew (the relay takes over), or null once its budget is spent. */
export function directRecoveryWait(tries: number): number | null {
  return tries < LAYOUT_DIRECT_RECOVERIES ? LAYOUT_REDIAL_MS[0] : null
}

/** The card's view while a new layout line is dialled. */
export function viewWhileDialing(previous: LayoutView): LayoutView {
  return previous.kind === 'picture' ? previous : { kind: 'loading' }
}
