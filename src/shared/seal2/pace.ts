/**
 * HOW MUCH OF A SESSION MAY STAND ON ITS LINE AT ONCE (the sender's side alone).
 *
 * A session is one ordered line of records: what is sealed cannot be overtaken.
 * Each stream may have a window of a megabyte sealed ahead of its reader, so on
 * a line of 100 KB/s a small answer waited ten seconds behind a big one (measured
 * 2026-12-27). What the line does not need yet waits unsealed instead, and the
 * streams take turns (turns.ts).
 *
 * How much it needs is read off the far end's ACKs. The way there and back is the
 * shortest wait for one of late. An ACK may wait more, for the far end's POST on
 * its way (http-link.ts · an ACK opens none beside another): as long as ACKs come
 * apart, a whole trip while the far end only reads, much less while it also asks.
 * One that took longer than the two and QUEUE_MS stood behind other records: the
 * line is full, and the window becomes what the line moves in that time. One that
 * came sooner, while something waited here, says the line can take more, and the
 * window grows by a part of what was acknowledged.
 */

/** Before the first ACK says anything. A slow line has this much ahead of a small answer, once a session. */
export const PACE_START = 192 * 1024
export const PACE_MIN = 16 * 1024
export const PACE_QUEUE_MS = 250
/** How long the shortest wait stands before it is measured again. */
export const PACE_TRIP_MS = 60_000
/** By a quarter a trip at most: twice that, and small answers waited half as long again (measured). */
const GROWTH = 1 / 4
/**
 * Until the line was first full it grows by far more, so that a quick line is not
 * kept waiting, to this many times what the line has shown at most.
 */
const FIRST_GROWTH = 7
const FIRST_REACH = 3
/** ACKs this close came together; so many times apart are kept. */
const SAME_MS = 5
const GAPS = 6
/** A piece is this part of the window, within these bounds: how long one stream's turn is. */
const PIECES = 8
export const PIECE_MIN = 4 * 1024
export const PIECE_MAX = 64 * 1024

interface Sent {
  readonly seq: number
  readonly at: number
  readonly bytes: number
  /** What had been acknowledged when it went, and when that was heard. */
  readonly delivered: number
  readonly deliveredAt: number
  /** Something waited here behind it. */
  readonly held: boolean
}

interface Trip {
  readonly at: number
  readonly ms: number
}

export interface SealPace {
  window(): number
  piece(): number
  sent(seq: number, bytes: number, held: boolean): void
  /** The far end has every record below `next`. */
  acknowledged(next: number): void
  /** Another line carries the session: what was learned was the old one's. */
  reset(): void
}

export function createSealPace(now: () => number, max: number): SealPace {
  let flying: Sent[] = []
  let delivered = 0
  let deliveredAt = now()
  /** Falling waits only, the shortest first. */
  let trips: readonly Trip[] = []
  let gaps: readonly number[] = []
  let window = PACE_START
  let filled = false

  const within = (bytes: number): number => Math.min(max, Math.max(PACE_MIN, Math.round(bytes)))

  const measure = (record: Sent, acked: number, at: number): void => {
    const trip = Math.max(1, at - record.at)
    trips = [...trips.filter((one) => at - one.at < PACE_TRIP_MS && one.ms < trip), { at, ms: trip }]
    const shortest = trips[0].ms
    const enough = shortest + (gaps.length === 0 ? shortest : Math.max(...gaps)) + PACE_QUEUE_MS
    const moved = ((delivered - record.delivered) / Math.max(1, at - record.deliveredAt)) * enough
    if (trip > enough) {
      filled = true
      window = within(moved)
    } else if (record.held && filled) window = within(window + acked * GROWTH)
    else if (record.held) window = Math.max(window, within(Math.min(window + acked * FIRST_GROWTH, moved * FIRST_REACH)))
  }

  return {
    window: () => window,
    piece: () => Math.min(PIECE_MAX, Math.max(PIECE_MIN, Math.floor(window / PIECES))),
    sent(seq, bytes, held) {
      const at = now()
      // After a silence the clock starts with what goes now, not with the last thing heard.
      if (flying.length === 0) deliveredAt = at
      flying.push({ seq, at, bytes, delivered, deliveredAt, held })
    },
    acknowledged(next) {
      const count = flying.findIndex((record) => record.seq >= next)
      const taken = flying.splice(0, count === -1 ? flying.length : count)
      if (taken.length === 0) return
      const at = now()
      if (at - deliveredAt > SAME_MS) gaps = [...gaps.slice(1 - GAPS), at - deliveredAt]
      const acked = taken.reduce((sum, record) => sum + record.bytes, 0)
      delivered += acked
      deliveredAt = at
      measure(taken[taken.length - 1], acked, at)
    },
    reset() {
      flying = []
      trips = []
      gaps = []
      window = PACE_START
      filled = false
      deliveredAt = now()
    }
  }
}
