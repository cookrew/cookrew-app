/**
 * WHEN A CARD'S REPLICA LINE IS DIALLED AGAIN, AND WHAT THE CARD SHOWS MEANWHILE
 * (use-replica-stream.ts).
 *
 * A copy that was drawn and lost its line is dialled again, further apart each
 * time; a redial that fails before drawing keeps the chain going until it runs
 * out. A FIRST line that never drew a copy is not dialled again: the Mac's
 * switch is off, or it refused the socket, and dialling would only flap. The
 * card stays the picture until it is opened again.
 *
 * NEVER BLANK (owner, 2026-12-01: 黑屏或白屏). The picture is mounted only when
 * the view says picture (ReplicaFrame.tsx), so a card that shows it keeps it
 * while a new line is dialled; it goes native only once the new copy is drawn.
 * Anything else waits as loading, which the run bounds (REPLICA_MOUNT_MS).
 */
import type { ReplicaView } from './replica-face'

/** How long after a dropped line each new dial waits; past the last, the card stays the picture. */
export const REPLICA_REDIAL_MS = [1000, 2000, 4000, 8000, 16000] as const

/** The wait before dialling again after `redials` redials, or null for none. */
export function redialWait(redials: number, afterMount: boolean): number | null {
  if (!afterMount && redials === 0) return null
  return REPLICA_REDIAL_MS[redials] ?? null
}

/** The card's view while a new replica line is dialled. */
export function viewWhileDialing(previous: ReplicaView): ReplicaView {
  return previous.kind === 'picture' ? previous : { kind: 'loading' }
}
