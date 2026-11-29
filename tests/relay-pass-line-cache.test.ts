import { describe, expect, it } from 'vitest'
import {
  LINE_PASS_PATH,
  NOT_OFFERED_MS,
  PASS_BODY_MAX,
  REFRESH_AT,
  REFUSED_MS,
  RENEW_AT,
  RETRY_AFTER_MAX_MS,
  ROTATE_AT,
  UNAUTHENTICATED_MS,
  UNREADABLE_MS,
  USABLE_UNTIL,
  createRelayPassCache,
  readLinePass,
  readRelayOrigin,
  type LinePassIdentity,
  type PassAsk
} from '../src/main/relay-pass-line-cache'
import { DEVICE, NODE, ORIGIN, PHONE, REGISTRY_NOW, TTL, USERNAME, answer, linePassClaims, manualTime, passBody, settle, tokenOf } from './support/relay-pass-line-kit'

/**
 * THE LINE PASS, FETCHED AND HELD.
 *
 * A pass is asked of this account's own registry with the session the
 * accounts class keeps (the cache is handed a function that answers a
 * Response, and never the token). What comes back is believed only as far as
 * the desktop can check it — the relay checks the signature — and is timed
 * from when it ARRIVED, by its own stated lifetime, so a desktop clock that is
 * hours wrong still renews in time. Every refusal waits before asking again,
 * for as long as that refusal deserves.
 */

const ME: LinePassIdentity = { username: USERNAME, deviceId: DEVICE }
/** The desktop's clock, nowhere near the registry's. */
const LOCAL = Date.parse('2026-11-28T03:00:00Z')

interface Asked {
  init: RequestInit
}

const harness = (
  answers: (() => Response | Promise<Response> | 'offline')[],
  identity: () => LinePassIdentity | null = () => ME,
  options: { allowLoopbackOrigin?: boolean } = {}
) => {
  const time = manualTime(LOCAL)
  const asked: Asked[] = []
  const logs: string[] = []
  let at = 0
  const ask: PassAsk = async (init) => {
    asked.push({ init })
    const next = answers[Math.min(at, answers.length - 1)]
    at += 1
    const out = await next()
    return out === 'offline' ? { ok: false, reason: 'offline' } : { ok: true, response: out }
  }
  const cache = createRelayPassCache({ node: NODE, ask, identity, now: time.now, random: () => 1, log: (m) => logs.push(m), ...options })
  return { cache, time, asked, logs }
}

describe('readRelayOrigin', () => {
  it.each([
    ['a bare https origin', 'https://edge-hk.example.net'],
    ['an https origin with a port', 'https://edge-hk.example.net:8443'],
    ['a name under cookrew.dev', 'https://hk-1.relay.cookrew.dev']
  ])('takes %s, exactly as written', (_why, origin) => {
    expect(readRelayOrigin(origin)).toBe(origin)
  })

  it.each([
    ['not a string', 7],
    ['empty', ''],
    ['not a url', 'edge-hk.example.net'],
    ['plain http', 'http://edge-hk.example.net'],
    ['another scheme', 'wss://edge-hk.example.net'],
    ['a trailing slash', 'https://edge-hk.example.net/'],
    ['a path', 'https://edge-hk.example.net/relay'],
    ['a query', 'https://edge-hk.example.net?x=1'],
    ['a fragment', 'https://edge-hk.example.net#x'],
    ['userinfo', 'https://u:p@edge-hk.example.net'],
    ['a user alone', 'https://u@edge-hk.example.net'],
    ['the default port spelled out (not the exact origin)', 'https://edge-hk.example.net:443'],
    ['uppercase (not the exact origin)', 'https://Edge-HK.example.net'],
    ['a unicode host (not the exact origin)', 'https://ëdge.example.net'],
    ['a trailing dot', 'https://edge-hk.example.net.'],
    ['whitespace', ' https://edge-hk.example.net'],
    ['loopback http, uninvited', 'http://127.0.0.1:9000'],
    ['too long', `https://${'a'.repeat(300)}.example.net`]
  ])('refuses %s', (_why, origin) => {
    expect(readRelayOrigin(origin)).toBeNull()
  })

  it('takes plain-http loopback only when a test asks by name, and nothing more than the bare origin', () => {
    const loopback = { allowLoopbackOrigin: true }
    expect(readRelayOrigin('http://127.0.0.1:9000', loopback)).toBe('http://127.0.0.1:9000')
    expect(readRelayOrigin('http://127.0.0.1:9000/x', loopback)).toBeNull()
    expect(readRelayOrigin('http://localhost:9000', loopback)).toBeNull()
    expect(readRelayOrigin('http://127.0.0.1.evil.example:9000', loopback)).toBeNull()
    expect(readRelayOrigin('http://10.0.0.1:9000', loopback)).toBeNull()
  })
})

describe('readLinePass', () => {
  const want = { node: NODE, identity: ME }

  it('times a good pass from its arrival and its own lifetime, never the registry clock', () => {
    const claims = linePassClaims()
    const read = readLinePass(passBody(claims), want, LOCAL)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.pass.jti).toBe(claims.jti)
    expect(read.pass.lifetimeMs).toBe(TTL)
    expect(read.pass.receivedAt).toBe(LOCAL)
    expect(read.pass.refreshAt).toBe(LOCAL + TTL * REFRESH_AT)
    expect(read.pass.renewAt).toBe(LOCAL + TTL * RENEW_AT)
    expect(read.pass.usableUntil).toBe(LOCAL + TTL * USABLE_UNTIL)
    // The registry's own numbers, kept only to compare one pass with another (never with this clock).
    expect(read.pass.sid).toBe(claims.sid)
    expect(read.pass.exp).toBe(claims.exp)
    expect(read.pass.rotateAt).toBe(LOCAL + TTL * ROTATE_AT)
    expect(read.pass.expiresAt).toBe(LOCAL + TTL)
    expect(read.pass.token).toBe(tokenOf(claims))
    // Where the line goes is the registry's word, carried with the pass it is for.
    expect(read.pass.origin).toBe(ORIGIN)
  })

  it('orders its moments: refresh, then renew, then last dial, then rotate, then expiry', () => {
    expect(REFRESH_AT).toBeLessThan(RENEW_AT)
    expect(RENEW_AT).toBeLessThan(USABLE_UNTIL)
    expect(USABLE_UNTIL).toBeLessThan(ROTATE_AT)
    // Room between renewing and the forced redial for the relay's one-ask-per-30-s to allow a retry or two.
    expect(TTL * (ROTATE_AT - RENEW_AT)).toBeGreaterThanOrEqual(60_000)
    expect(ROTATE_AT).toBeLessThan(1)
    // A ten-minute pass rotates with at least the relay's own 60 s skew to spare before its exp.
    expect(TTL * (1 - ROTATE_AT)).toBeGreaterThanOrEqual(60_000)
  })

  it.each([
    ['a session token (scope is not relay)', { body: passBody(linePassClaims({ scope: 'session', aud: undefined })) }, 'scope'],
    ['another node', { body: passBody(linePassClaims({ aud: 'relay:fra-1' })) }, 'audience'],
    ['a body naming another node', { body: passBody(linePassClaims(), { node: 'fra-1' }) }, 'node'],
    ['a caller pass', { body: passBody(linePassClaims({ role: 'caller' }), { role: 'caller' }) }, 'role'],
    ['a caller claim under a line body',{ body: passBody(linePassClaims({ role: 'caller' })) }, 'role'],
    ['another device', { body: passBody(linePassClaims({ dev: PHONE, mach: [PHONE] })) }, 'device'],
    ['another account', { body: passBody(linePassClaims({ sub: 'mallory' })) }, 'account'],
    ['a device that is not one of the machines', { body: passBody(linePassClaims({ mach: [PHONE] })) }, 'not_machine'],
    ['an exp the body and claims disagree on', { body: passBody(linePassClaims(), { exp: REGISTRY_NOW + 1 }) }, 'exp'],
    ['a lifetime too long', { body: passBody(linePassClaims({ exp: REGISTRY_NOW + 2 * 60 * 60_000 })) }, 'lifetime'],
    ['a lifetime too short', { body: passBody(linePassClaims({ exp: REGISTRY_NOW + 5_000 })) }, 'lifetime'],
    ['an exp before its iat', { body: passBody(linePassClaims({ exp: REGISTRY_NOW - 1 })) }, 'lifetime'],
    ['no jti', { body: passBody(linePassClaims({ jti: '' })) }, 'claims'],
    // Without its sitting a pass cannot be told to be the same sign-in as the one a line stands on.
    ['no sid', { body: passBody(linePassClaims({ sid: '' })) }, 'claims'],
    ['a token of three parts', { body: { ...passBody(), pass: 'a.b.c' } }, 'claims'],
    ['a token that is not base64url', { body: { ...passBody(), pass: 'a+b.c' } }, 'claims'],
    ['a token too large', { body: { ...passBody(), pass: `${'a'.repeat(9000)}.b` } }, 'claims'],
    ['claims that are not json', { body: { ...passBody(), pass: `${Buffer.from('{').toString('base64url')}.c2ln` } }, 'claims'],
    ['no pass at all', { body: { exp: 1, node: NODE, role: 'line' } }, 'shape'],
    ['an array', { body: [] }, 'shape'],
    // A registry from before origins: no address, so no line (fail closed), never a guess at one.
    ['no origin', { body: passBody(linePassClaims(), { origin: undefined }) }, 'origin'],
    ['an origin that is not https', { body: passBody(linePassClaims(), { origin: 'http://edge-hk.example.net' }) }, 'origin'],
    ['an origin with a path', { body: passBody(linePassClaims(), { origin: 'https://edge-hk.example.net/x' }) }, 'origin'],
    ['an origin with credentials', { body: passBody(linePassClaims(), { origin: 'https://u:p@edge-hk.example.net' }) }, 'origin'],
    ['loopback, uninvited', { body: passBody(linePassClaims(), { origin: 'http://127.0.0.1:9000' }) }, 'origin']
  ])('refuses %s', (_why, input, reason) => {
    expect(readLinePass(input.body, want, LOCAL)).toEqual({ ok: false, reason })
  })

  it('takes loopback when a test asks for it by name', () => {
    const read = readLinePass(passBody(linePassClaims(), { origin: 'http://127.0.0.1:9000' }), { ...want, allowLoopbackOrigin: true }, LOCAL)
    expect(read.ok && read.pass.origin).toBe('http://127.0.0.1:9000')
  })
})

describe('createRelayPassCache', () => {
  it('asks the registry for a line on this node, and nothing else', async () => {
    const { cache, asked } = harness([() => answer(201, passBody())])
    await cache.ensure()
    expect(asked).toHaveLength(1)
    expect(asked[0].init.method).toBe('POST')
    // Never followed somewhere else with the session riding along.
    expect(asked[0].init.redirect).toBe('error')
    expect(JSON.parse(String(asked[0].init.body))).toEqual({ node: NODE, role: 'line' })
    expect(LINE_PASS_PATH).toBe('/v2/me/relay-pass')
  })

  it('holds a good pass until its last dial, and wants the next one from its refresh moment', async () => {
    const first = linePassClaims()
    const { cache, time, asked } = harness([() => answer(201, passBody(first)), () => answer(201, passBody(linePassClaims()))])
    expect(cache.current()).toBeNull()
    expect(cache.due()).toBe(true)
    const held = await cache.ensure()
    expect(held?.jti).toBe(first.jti)
    expect(cache.current()?.jti).toBe(first.jti)
    expect(cache.due()).toBe(false)
    time.set(LOCAL + TTL * REFRESH_AT)
    expect(cache.due()).toBe(true)
    // Still good to dial on while the next one is fetched.
    expect(cache.current()?.jti).toBe(first.jti)
    time.set(LOCAL + TTL * USABLE_UNTIL)
    expect(cache.current()).toBeNull()
    const next = await cache.ensure()
    expect(next?.jti).not.toBe(first.jti)
    expect(asked).toHaveLength(2)
  })

  it('asks once for many callers at once', async () => {
    let release: (r: Response) => void = () => undefined
    const { cache, asked } = harness([() => new Promise<Response>((resolve) => (release = resolve))])
    const all = Promise.all([cache.ensure(), cache.ensure(), cache.ensure()])
    await settle()
    release(answer(201, passBody()))
    const got = await all
    expect(asked).toHaveLength(1)
    expect(new Set(got.map((p) => p?.jti)).size).toBe(1)
  })

  it('does not ask again while a good pass is held and not yet due', async () => {
    const { cache, asked } = harness([() => answer(201, passBody())])
    await cache.ensure()
    await cache.ensure()
    await cache.ensure()
    expect(asked).toHaveLength(1)
  })

  it.each([
    ['404 (this registry offers no relays, or not this one)', 404, {}, NOT_OFFERED_MS],
    ['403 (not a machine, or a console)', 403, {}, REFUSED_MS],
    ['400 (a device id that cannot name a line)', 400, {}, REFUSED_MS],
    ['401 (the session is over)', 401, {}, UNAUTHENTICATED_MS],
    ['429 with retry-after', 429, { 'retry-after': '42' }, 42_000],
    ['503 with retry-after', 503, { 'retry-after': '60' }, 60_000],
    ['429 with an absurd retry-after (clamped)', 429, { 'retry-after': '999999' }, RETRY_AFTER_MAX_MS]
  ])('waits after %s exactly as long as it deserves', async (_why, status, headers, wait) => {
    const { cache, time, asked } = harness([() => answer(status, { error: 'x' }, headers), () => answer(201, passBody())])
    expect(await cache.ensure()).toBeNull()
    expect(cache.status().blockedForMs).toBe(wait)
    time.advance(wait - 1)
    expect(cache.due()).toBe(false)
    await cache.ensure()
    expect(asked).toHaveLength(1)
    time.advance(1)
    expect(cache.due()).toBe(true)
    expect((await cache.ensure())?.jti).toBeDefined()
    expect(asked).toHaveLength(2)
  })

  it('backs off further on every failure that names no wait, and starts again on a success', async () => {
    const { cache, time } = harness([
      () => answer(500, {}),
      () => 'offline',
      () => answer(502, {}),
      () => answer(201, passBody()),
      () => answer(500, {})
    ])
    const waits: number[] = []
    for (let i = 0; i < 3; i += 1) {
      await cache.ensure()
      waits.push(cache.status().blockedForMs)
      time.advance(cache.status().blockedForMs)
    }
    expect(waits[1]).toBeGreaterThan(waits[0])
    expect(waits[2]).toBeGreaterThan(waits[1])
    expect(await cache.ensure()).not.toBeNull()
    time.set(LOCAL + 10 * 60 * 60_000)
    await cache.ensure()
    expect(cache.status().blockedForMs).toBe(waits[0])
  })

  it('fails closed on a 201 it cannot believe, and waits before asking again', async () => {
    const { cache, logs } = harness([() => answer(201, passBody(linePassClaims({ aud: 'relay:fra-1' })))])
    expect(await cache.ensure()).toBeNull()
    expect(cache.current()).toBeNull()
    expect(cache.status().blockedForMs).toBe(UNREADABLE_MS)
    expect(cache.status().lastRefusal).toBe('unreadable:audience')
    expect(logs.join('\n')).toContain('audience')
  })

  it('holds no pass whose origin is not an exact https origin, and takes loopback only when built to', async () => {
    const loopback = () => answer(201, passBody(linePassClaims(), { origin: 'http://127.0.0.1:9000' }))
    const plain = harness([loopback])
    expect(await plain.cache.ensure()).toBeNull()
    expect(plain.cache.status().lastRefusal).toBe('unreadable:origin')
    const testing = harness([loopback], () => ME, { allowLoopbackOrigin: true })
    expect((await testing.cache.ensure())?.origin).toBe('http://127.0.0.1:9000')
  })

  it('takes only a 201', async () => {
    const { cache } = harness([() => answer(200, passBody())])
    expect(await cache.ensure()).toBeNull()
  })

  it('refuses an answer larger than any pass', async () => {
    const { cache } = harness([() => answer(201, { ...passBody(), pad: 'x'.repeat(PASS_BODY_MAX) })])
    expect(await cache.ensure()).toBeNull()
    expect(cache.status().lastRefusal).toBe('unreadable:shape')
  })

  it('never asks with no identity, and holds nothing for one', async () => {
    const { cache, asked } = harness([() => answer(201, passBody())], () => null)
    expect(await cache.ensure()).toBeNull()
    expect(cache.due()).toBe(false)
    expect(asked).toHaveLength(0)
  })

  it('drops a pass the moment the account or device changes, and lifts any wait with it', async () => {
    let who: LinePassIdentity | null = ME
    const { cache, asked } = harness([() => answer(201, passBody()), () => answer(403, {}), () => answer(201, passBody(linePassClaims({ sub: 'other' })))], () => who)
    await cache.ensure()
    expect(cache.current()).not.toBeNull()
    who = { username: 'other', deviceId: DEVICE }
    expect(cache.current()).toBeNull()
    // The pass asked for under the old account is not offered under the new one.
    expect(cache.due()).toBe(true)
    await cache.ensure()
    expect(cache.status().blockedForMs).toBe(REFUSED_MS)
    who = ME
    expect(cache.due()).toBe(true)
    who = { username: 'other', deviceId: DEVICE }
    expect(cache.due()).toBe(true)
    await cache.ensure()
    expect(cache.current()?.username).toBe('other')
    expect(asked).toHaveLength(3)
  })

  it('throws away a pass that arrives after the identity it was asked for has gone', async () => {
    let who: LinePassIdentity | null = ME
    let release: (r: Response) => void = () => undefined
    const { cache } = harness([() => new Promise<Response>((resolve) => (release = resolve))], () => who)
    const pending = cache.ensure()
    await settle()
    who = { username: 'other', deviceId: DEVICE }
    release(answer(201, passBody()))
    expect(await pending).toBeNull()
    who = ME
    expect(cache.current()).toBeNull()
  })

  it('discards a pass by its id, and then wants another', async () => {
    const { cache } = harness([() => answer(201, passBody())])
    const held = await cache.ensure()
    cache.discard('not-this-one')
    expect(cache.current()?.jti).toBe(held?.jti)
    cache.discard(held?.jti ?? '')
    expect(cache.current()).toBeNull()
    expect(cache.due()).toBe(true)
  })

  it('never writes a pass into its log', async () => {
    const claims = linePassClaims()
    const { cache, logs, time } = harness([() => answer(201, passBody(claims)), () => answer(500, {}), () => answer(201, passBody(linePassClaims({ aud: 'x' })))])
    await cache.ensure()
    time.set(LOCAL + TTL)
    await cache.ensure()
    time.advance(cache.status().blockedForMs)
    await cache.ensure()
    const all = logs.join('\n')
    expect(logs.length).toBeGreaterThan(0)
    expect(all).not.toContain(tokenOf(claims))
    // Nor the signed half of one, which is what makes it a credential.
    expect(all).not.toContain('c2lnbmF0dXJl')
  })

  it('answers a status a health line can show, with no token in it', async () => {
    const claims = linePassClaims()
    const { cache, time } = harness([() => answer(201, passBody(claims))])
    await cache.ensure()
    time.advance(60_000)
    const status = cache.status()
    expect(status.held).toEqual({ expiresInMs: TTL - 60_000 })
    expect(JSON.stringify(status)).not.toContain(tokenOf(claims))
  })
})
