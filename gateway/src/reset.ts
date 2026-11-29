/**
 * THE UPSTREAM'S DAY. RouterBrain resets a sub-key's daily credit at
 * midnight in UTC+8; both the offset and the hour are config, should it move.
 */

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** When the day `now` falls in began (ms). */
export function periodStart(now: number, utcOffsetHours: number, resetHour: number): number {
  const shift = (utcOffsetHours - resetHour) * HOUR_MS
  return Math.floor((now + shift) / DAY_MS) * DAY_MS - shift
}

/** When the day `now` falls in ends (ms). */
export const nextReset = (now: number, utcOffsetHours: number, resetHour: number): number => periodStart(now, utcOffsetHours, resetHour) + DAY_MS
