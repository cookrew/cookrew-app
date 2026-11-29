import { describe, expect, it } from 'vitest'
import {
  RENEW_ANSWER_MAX,
  RENEW_LOST_RETRY_MS,
  RENEW_REFUSED_RETRY_MS,
  fetchRenewal,
  renewPath,
  renewStep,
  type RenewAnswer
} from '../src/main/relay-pass-line-renew'

/**
 * THE RENEWAL ON THE WIRE, AND WHAT EACH ANSWER MEANS.
 *
 * The request carries two line passes and nothing else, goes to one origin and
 * never follows a redirect off it. Every answer the relay gives
 * (relay/src/canvas.ts · renewal) maps to one step for the line; an answer
 * that cannot be read is no answer, and is asked again.
 */

const CALL = { url: 'https://hk-1.relay.cookrew.dev/v2/canvas/link/dev-1/pass', bearer: 'old.pass', pass: 'new.pass' }

const fakeFetch = (respond: () => Response | Promise<Response>) => {
  const seen: { url: string; init: RequestInit }[] = []
  const impl = (async (url: string, init: RequestInit) => {
    seen.push({ url, init })
    return respond()
  }) as unknown as typeof fetch
  return { impl, seen }
}

describe('fetchRenewal', () => {
  it('sends the line pass as Bearer and the next one in the body, to that url only, following no redirect', async () => {
    const { impl, seen } = fakeFetch(() => new Response(JSON.stringify({ ok: true, exp: 42 }), { status: 200 }))
    expect(await fetchRenewal(impl)(CALL)).toEqual({ ok: true, status: 200, retryAfterMs: null, exp: 42 })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(CALL.url)
    expect(seen[0].init.method).toBe('POST')
    expect(seen[0].init.redirect).toBe('error')
    expect(seen[0].init.headers).toEqual({ authorization: 'Bearer old.pass', 'content-type': 'application/json' })
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ pass: 'new.pass' })
    expect(seen[0].init.signal).toBeInstanceOf(AbortSignal)
  })

  it('reads retry-after, within bounds', async () => {
    const at = async (value: string): Promise<RenewAnswer> =>
      fetchRenewal(fakeFetch(() => new Response('{}', { status: 429, headers: { 'retry-after': value } })).impl)(CALL)
    expect(await at('7')).toMatchObject({ status: 429, retryAfterMs: 7_000 })
    expect(await at('0')).toMatchObject({ retryAfterMs: 1_000 })
    expect(await at('99999')).toMatchObject({ retryAfterMs: 60_000 })
    expect(await at('soon')).toMatchObject({ retryAfterMs: null })
  })

  it.each([
    ['not json', 'nope'],
    ['ok false', JSON.stringify({ ok: false, exp: 42 })],
    ['no exp', JSON.stringify({ ok: true })],
    ['exp not a number', JSON.stringify({ ok: true, exp: '42' })],
    ['an answer larger than any', JSON.stringify({ ok: true, exp: 42, pad: 'x'.repeat(RENEW_ANSWER_MAX) })]
  ])('reads no exp from a 200 that is %s', async (_why, body) => {
    expect(await fetchRenewal(fakeFetch(() => new Response(body, { status: 200 })).impl)(CALL)).toMatchObject({ ok: true, status: 200, exp: null })
  })

  it('is no answer when nothing arrived: a network error, a redirect refused, a timeout', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    expect(await fetchRenewal(failing)(CALL)).toEqual({ ok: false })
  })

  it('names its path from the device id, encoded', () => {
    expect(renewPath('0f0e0d0c-0b0a-4909-8807-060504030201')).toBe('/v2/canvas/link/0f0e0d0c-0b0a-4909-8807-060504030201/pass')
    expect(renewPath('a/b')).toBe('/v2/canvas/link/a%2Fb/pass')
  })
})

describe('renewStep', () => {
  const answer = (status: number, extra: Partial<{ retryAfterMs: number | null; exp: number | null }> = {}): RenewAnswer => ({
    ok: true,
    status,
    retryAfterMs: null,
    exp: null,
    ...extra
  })

  it.each([
    ['200 at the new exp', answer(200, { exp: 99 }), { do: 'applied' }],
    ['200 at another exp', answer(200, { exp: 98 }), { do: 'distrust', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['200 with none', answer(200), { do: 'distrust', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['no answer', { ok: false } as RenewAnswer, { do: 'repeat', waitMs: RENEW_LOST_RETRY_MS }],
    ['429 with a wait', answer(429, { retryAfterMs: 12_000 }), { do: 'repeat', waitMs: 12_000 }],
    ['429 with none', answer(429), { do: 'repeat', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['403 renewal_refused', answer(403), { do: 'remint', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['401', answer(401), { do: 'redial' }],
    ['409 no_link', answer(409), { do: 'redial' }],
    ['404 (a relay before renewals)', answer(404), { do: 'unsupported' }],
    ['400', answer(400), { do: 'distrust', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['413', answer(413), { do: 'distrust', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['408', answer(408), { do: 'repeat', waitMs: RENEW_REFUSED_RETRY_MS }],
    ['503 with a wait', answer(503, { retryAfterMs: 5_000 }), { do: 'repeat', waitMs: 5_000 }]
  ])('%s', (_why, given, step) => {
    expect(renewStep(given, 99)).toEqual(step)
  })
})
