import { describe, expect, it } from 'vitest'
import { createRateLimiter } from '../src/rate-limit'
import { nextReset, periodStart } from '../src/reset'
import { refusal, surfaceOf } from '../src/refusal'

describe('the per-user rate limit', () => {
  it('lets 60 a minute through, refuses the 61st with when to come back, and forgets after the window', () => {
    const limiter = createRateLimiter(60)
    const t0 = 1_000_000
    for (let i = 0; i < 60; i += 1) expect(limiter.take('ada', t0 + i * 10).ok).toBe(true)
    expect(limiter.take('ada', t0 + 700)).toEqual({ ok: false, retryAfterS: 60 })
    expect(limiter.take('bob', t0 + 700).ok).toBe(true)
    expect(limiter.take('ada', t0 + 60_001).ok).toBe(true)
  })
})

describe('the upstream’s daily reset', () => {
  it('is midnight at UTC+8 by default, and the hour can be set', () => {
    const at = Date.UTC(2026, 10, 29, 15, 30)
    expect(new Date(periodStart(at, 8, 0)).toISOString()).toBe('2026-11-28T16:00:00.000Z')
    expect(new Date(nextReset(at, 8, 0)).toISOString()).toBe('2026-11-29T16:00:00.000Z')
    expect(new Date(periodStart(Date.UTC(2026, 10, 29, 16, 0), 8, 0)).toISOString()).toBe('2026-11-29T16:00:00.000Z')
    expect(new Date(periodStart(at, 8, 4)).toISOString()).toBe('2026-11-28T20:00:00.000Z')
    expect(new Date(periodStart(at, 0, 0)).toISOString()).toBe('2026-11-29T00:00:00.000Z')
  })
})

describe('refusals', () => {
  it('know their surface by path', () => {
    expect(surfaceOf('/v1/chat/completions')).toBe('openai')
    expect(surfaceOf('/anthropic/v1/messages')).toBe('anthropic')
    expect(surfaceOf('/cookrew/usage')).toBe('plain')
  })

  it('are OpenAI-shaped under /v1, carrying the code and a sentence', () => {
    const answer = refusal('openai', 'model_not_offered')
    expect(answer.status).toBe(403)
    expect(answer.body).toMatchObject({ error: { code: 'model_not_offered', type: 'permission_error', param: null } })
    expect((answer.body as { error: { message: string } }).error.message).toMatch(/\.$/)
  })

  it('are Anthropic-shaped under /anthropic', () => {
    const answer = refusal('anthropic', 'rate_limited')
    expect(answer.status).toBe(429)
    expect(answer.body).toMatchObject({ type: 'error', error: { type: 'rate_limit_error', code: 'rate_limited' } })
  })

  it('are { error, message } elsewhere, with the contract’s statuses', () => {
    expect(refusal('plain', 'unauthenticated')).toMatchObject({ status: 401, body: { error: 'unauthenticated' } })
    expect(refusal('plain', 'user_daily_limit').status).toBe(429)
    expect(refusal('plain', 'global_daily_limit').status).toBe(429)
    expect(refusal('plain', 'upstream_unavailable').status).toBe(502)
    expect(refusal('plain', 'upstream_unavailable', 'Try later.').body).toEqual({ error: 'upstream_unavailable', message: 'Try later.' })
  })
})
