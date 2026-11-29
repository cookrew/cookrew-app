import { describe, expect, it } from 'vitest'
import { createRateLimiter } from '../src/turn/rate'

/**
 * HOW OFTEN /v1/turn ANSWERS ONE DEVICE, OR ONE ACCOUNT: a bucket per key that
 * holds `perMinute` and fills again at `perMinute` a minute. A refusal says
 * how long until the next one would be taken. Keys are kept in memory only,
 * and a bucket that is full again is forgotten; when every one it may keep is
 * still in use, a new key is refused rather than the table grown.
 */

const START = 1_800_000_000_000

const limiter = (perMinute: number, maxKeys = 1_000) => {
  const clock = { now: START }
  return { clock, limit: createRateLimiter({ perMinute, maxKeys, now: () => clock.now }) }
}

describe('a rate limit', () => {
  it('lets a burst of perMinute through, then says how long until the next', () => {
    const { limit } = limiter(3)
    expect([1, 2, 3].map(() => limit.take('phone').ok)).toEqual([true, true, true])
    expect(limit.take('phone')).toEqual({ ok: false, retryAfterMs: 20_000 })
  })

  it('fills again at perMinute a minute, and never past perMinute', () => {
    const { clock, limit } = limiter(3)
    ;[1, 2, 3].forEach(() => limit.take('phone'))
    clock.now += 19_999
    expect(limit.take('phone').ok).toBe(false)
    clock.now += 1
    expect(limit.take('phone').ok).toBe(true)
    expect(limit.take('phone').ok).toBe(false)
    clock.now += 60 * 60_000
    expect([1, 2, 3, 4].map(() => limit.take('phone').ok)).toEqual([true, true, true, false])
  })

  it('keeps each key apart', () => {
    const { limit } = limiter(1)
    expect(limit.take('a').ok).toBe(true)
    expect(limit.take('a').ok).toBe(false)
    expect(limit.take('b').ok).toBe(true)
  })

  it('can be asked without spending', () => {
    const { limit } = limiter(1)
    expect(limit.peek('a')).toEqual({ ok: true })
    expect(limit.peek('a')).toEqual({ ok: true })
    expect(limit.take('a').ok).toBe(true)
    expect(limit.peek('a')).toEqual({ ok: false, retryAfterMs: 60_000 })
  })

  it('forgets a key whose bucket is full again, and refuses a new key rather than grow past maxKeys', () => {
    const { clock, limit } = limiter(2, 2)
    limit.take('a')
    limit.take('b')
    expect(limit.size()).toBe(2)
    // Every bucket it may keep is in use: a stranger waits, the ones it knows do not.
    expect(limit.take('c')).toEqual({ ok: false, retryAfterMs: 30_000 })
    expect(limit.take('a').ok).toBe(true)
    // Thirty seconds on, b is full again and can be forgotten to make room.
    clock.now += 30_000
    expect(limit.take('c').ok).toBe(true)
    expect(limit.size()).toBe(2)
  })
})
