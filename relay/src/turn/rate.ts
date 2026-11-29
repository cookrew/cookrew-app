/**
 * HOW OFTEN ONE KEY MAY BE ANSWERED: a bucket per key that holds `perMinute`
 * and fills again at `perMinute` a minute, so a burst of that many is taken
 * at once and then one every 60/perMinute seconds. /v1/turn keeps two — one
 * per device, one per account (route.ts) — because a credential is what
 * opens allocations on coturn, and an account must not be able to ask for
 * them without end from as many devices as it likes.
 *
 * Kept in memory and nowhere else, and never logged: a key is an account's
 * name or a device id. A bucket that is full again is the same as no bucket
 * and is forgotten; when every bucket it may keep (`maxKeys`) is still in
 * use, a key it has not seen is refused rather than the table grown, which
 * is the safe way to be wrong under a flood.
 */

export type RateVerdict = { readonly ok: true } | { readonly ok: false; readonly retryAfterMs: number }

export interface RateLimiter {
  /** Spend one, if there is one; otherwise how long until there is. */
  take(key: string): RateVerdict
  /** What take would say, spending nothing. */
  peek(key: string): RateVerdict
  /** Keys with a bucket that is not full. */
  size(): number
}

export interface RateLimiterOptions {
  readonly perMinute: number
  /** The most keys kept at once (DEFAULT_MAX_KEYS). */
  readonly maxKeys?: number
  readonly now?: () => number
}

export const DEFAULT_MAX_KEYS = 50_000
const MINUTE_MS = 60_000

interface Bucket {
  readonly tokens: number
  readonly at: number
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  if (!Number.isInteger(options.perMinute) || options.perMinute < 1) throw new Error('a rate limit needs a whole perMinute of at least 1')
  const now = options.now ?? Date.now
  const capacity = options.perMinute
  const msPerToken = MINUTE_MS / capacity
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS
  const buckets = new Map<string, Bucket>()

  const filled = (bucket: Bucket, at: number): Bucket => ({
    tokens: Math.min(capacity, bucket.tokens + Math.max(0, at - bucket.at) / msPerToken),
    at
  })

  /** Forget every bucket that is full again: it says nothing a missing one would not. */
  const prune = (at: number): void => {
    for (const [key, bucket] of buckets) if (filled(bucket, at).tokens >= capacity) buckets.delete(key)
  }

  /** How long until the soonest kept bucket is full again, so its place can go to somebody new. */
  const soonestRoom = (at: number): number =>
    Math.max(1, Math.ceil(Math.min(...[...buckets.values()].map((bucket) => (capacity - filled(bucket, at).tokens) * msPerToken))))

  const verdict = (key: string, spend: boolean): RateVerdict => {
    const at = now()
    const kept = buckets.get(key)
    if (kept === undefined && buckets.size >= maxKeys) {
      prune(at)
      if (buckets.size >= maxKeys) return { ok: false, retryAfterMs: soonestRoom(at) }
    }
    const bucket = kept === undefined ? { tokens: capacity, at } : filled(kept, at)
    if (bucket.tokens < 1) return { ok: false, retryAfterMs: Math.max(1, Math.ceil((1 - bucket.tokens) * msPerToken)) }
    if (spend) buckets.set(key, { tokens: bucket.tokens - 1, at })
    return { ok: true }
  }

  return {
    take: (key) => verdict(key, true),
    peek: (key) => verdict(key, false),
    size: () => buckets.size
  }
}
