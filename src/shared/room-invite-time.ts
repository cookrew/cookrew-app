import { inDuration } from './quota-view'

/**
 * HOW LONG UNTIL, said the way the room's sheets say it (docs/room-ux):
 * "expires in 24 h", "ends in 21 h". Rounded to the nearest hour from an hour
 * on, so a link minted a second ago still says 24 h; minutes below that, and
 * days past two of them. Null once the moment is past. Pure.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function timeUntil(at: number, now: number): string | null {
  const ms = at - now
  if (!Number.isFinite(ms) || ms <= 0) return null
  if (ms >= 2 * DAY) return `${Math.round(ms / DAY)} days`
  if (ms >= HOUR) return `${Math.round(ms / HOUR)} h`
  const rounded = Math.ceil(ms / MINUTE) * MINUTE
  return rounded === HOUR ? '1 h' : inDuration(rounded).replace(/m$/, ' min')
}
