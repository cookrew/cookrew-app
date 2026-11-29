/**
 * PER-USER RATE LIMIT: at most `perWindow` requests in any `windowMs`
 * (a sliding window). A refused request is not counted. Each user's times
 * are a new array on every take; the index of users is this limiter's own
 * private store (copying it per request would cost every user per request).
 */

export type Take = { readonly ok: true } | { readonly ok: false; readonly retryAfterS: number }

export interface RateLimiter {
  take(user: string, now: number): Take
}

const SWEEP_EVERY = 1_000

export function createRateLimiter(perWindow: number, windowMs = 60_000): RateLimiter {
  const hits = new Map<string, readonly number[]>()
  let takes = 0

  /** Users idle for a whole window are dropped, so the index holds only the active. */
  const sweep = (now: number): void => {
    for (const [user, times] of hits) if (times.length === 0 || now - times[times.length - 1] >= windowMs) hits.delete(user)
  }

  return {
    take: (user, now) => {
      takes += 1
      if (takes % SWEEP_EVERY === 0) sweep(now)
      const recent = (hits.get(user) ?? []).filter((time) => now - time < windowMs)
      if (recent.length >= perWindow) {
        hits.set(user, recent)
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) }
      }
      hits.set(user, [...recent, now])
      return { ok: true }
    }
  }
}
