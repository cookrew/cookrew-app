import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { PASS_MAX_BYTES, PASS_SKEW_MS, passStanding, relayAudience, verifyPass, type PassRole } from '../src/pass'
import { FEED_MAX_AGE_MS, createKeyRing, kidOf, type KeyRing } from '../src/keys'
import { AUDIENCE, DESKTOP, NODE_ID, makeSigner, passClaims, signToken } from './support/pass-kit'

/**
 * A RELAY PASS: the registry's signature over who is asking, checked offline.
 *
 * The format is the registry's own (base64url(claims).base64url(Ed25519)), in
 * a scope of its own (`relay`), for ONE relay (`aud = relay:<node id>`), in one
 * of two roles (a desktop holding its `line`, or a `caller`). Times are the
 * registry's milliseconds. Keys are pinned in the config and may be refetched
 * from the registry, at most once a minute when a pass names a key this relay
 * has not seen; the same fetch carries the revoked ids.
 */

const NOW = 1_800_000_000_000

const ring = (options: Partial<Parameters<typeof createKeyRing>[0]> = {}): KeyRing =>
  createKeyRing({ pinned: [], keysUrl: null, pollMs: 60_000, now: () => NOW, ...options })

const want = (role: PassRole = 'line', now = NOW) => ({ audience: AUDIENCE, role, now })

/** A keys endpoint that serves whatever `doc()` says now, and counts its callers. */
const keysEndpoint = (doc: () => unknown, date?: () => string) => {
  const calls = { count: 0 }
  const fetcher = (async () => {
    calls.count += 1
    return new Response(JSON.stringify(doc()), {
      status: 200,
      headers: { 'content-type': 'application/json', ...(date === undefined ? {} : { date: date() }) }
    })
  }) as unknown as typeof fetch
  return { calls, fetcher }
}

describe('a valid pass', () => {
  it('is read back claim for claim', () => {
    const signer = makeSigner('k1')
    const claims = passClaims({ kid: 'k1', iat: NOW, exp: NOW + 600_000 })
    const verdict = verifyPass(signToken({ ...claims }, signer.privateKey), want(), ring({ pinned: [signer.jwk] }))
    expect(verdict).toEqual({ ok: true, claims })
  })

  it('names this relay by its node id', () => {
    expect(relayAudience(NODE_ID)).toBe(AUDIENCE)
  })

  it('is verified against a key pinned without a kid, by the key’s RFC 7638 thumbprint', () => {
    const signer = makeSigner('ignored', false)
    const thumbprint = createHash('sha256')
      .update(JSON.stringify({ crv: 'Ed25519', kty: 'OKP', x: signer.jwk.x }))
      .digest('base64url')
    expect(kidOf(signer.jwk)).toBe(thumbprint)
    const token = signToken(passClaims({ kid: thumbprint, iat: NOW, exp: NOW + 1000 }), signer.privateKey)
    expect(verifyPass(token, want(), ring({ pinned: [signer.jwk] })).ok).toBe(true)
  })

  it('is taken in either role, but only in the role asked for', () => {
    const signer = makeSigner('k1')
    const keys = ring({ pinned: [signer.jwk] })
    const caller = signer.mint({ role: 'caller', iat: NOW, exp: NOW + 1000 })
    expect(verifyPass(caller, want('caller'), keys).ok).toBe(true)
    expect(verifyPass(caller, want('line'), keys)).toEqual({ ok: false, reason: 'wrong_role' })
  })
})

describe('time', () => {
  const signer = makeSigner('k1')
  const keys = ring({ pinned: [signer.jwk] })
  const at = (exp: number, iat = exp - 600_000): string => signer.mint({ iat, exp })

  it('refuses an expired pass', () => {
    expect(verifyPass(at(NOW - 10 * 60_000), want(), keys)).toEqual({ ok: false, reason: 'expired' })
  })

  it('forgives sixty seconds of clock skew, to the millisecond, and not one more', () => {
    expect(PASS_SKEW_MS).toBe(60_000)
    expect(verifyPass(at(NOW - PASS_SKEW_MS), want(), keys).ok).toBe(true)
    expect(verifyPass(at(NOW - PASS_SKEW_MS - 1), want(), keys)).toEqual({ ok: false, reason: 'expired' })
  })

  it('refuses a pass issued further in the future than the skew', () => {
    expect(verifyPass(at(NOW + 700_000, NOW + PASS_SKEW_MS), want(), keys).ok).toBe(true)
    expect(verifyPass(at(NOW + 700_000, NOW + PASS_SKEW_MS + 1), want(), keys)).toEqual({ ok: false, reason: 'not_yet_valid' })
  })

  it('refuses a pass that ends before it begins', () => {
    expect(verifyPass(at(NOW + 1000, NOW + 2000), want(), keys)).toEqual({ ok: false, reason: 'malformed' })
  })
})

describe('what a pass is for', () => {
  const signer = makeSigner('k1')
  const keys = ring({ pinned: [signer.jwk] })
  const mint = (over: Record<string, unknown>): string => signer.mint({ iat: NOW, exp: NOW + 1000, ...over })

  it('refuses a pass for another relay', () => {
    expect(verifyPass(mint({ aud: 'relay:relay-other' }), want(), keys)).toEqual({ ok: false, reason: 'wrong_audience' })
    expect(verifyPass(mint({ aud: `${AUDIENCE}x` }), want(), keys)).toEqual({ ok: false, reason: 'wrong_audience' })
  })

  it('refuses a token of any other scope, a session above all', () => {
    expect(verifyPass(mint({ scope: 'session' }), want(), keys)).toEqual({ ok: false, reason: 'wrong_scope' })
    expect(verifyPass(mint({ scope: 'canvas' }), want(), keys)).toEqual({ ok: false, reason: 'wrong_scope' })
  })

  it('refuses claims of the wrong shape, however well signed', () => {
    for (const bad of [
      { sub: 'Not A Handle' },
      { dev: 'not-a-uuid' },
      { mach: 'not-a-list' },
      { mach: ['not-a-uuid'] },
      { dn: 7 },
      { sid: '' },
      { jti: undefined },
      { exp: 'soon' },
      { role: 'admin' }
    ]) {
      const verdict = verifyPass(mint(bad), want(), keys)
      expect(verdict.ok, JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('a forged or broken pass', () => {
  const signer = makeSigner('k1')
  const keys = ring({ pinned: [signer.jwk] })
  const good = signer.mint({ iat: NOW, exp: NOW + 1000 })

  it('is refused when a claim was changed after signing', () => {
    const [body, signature] = good.split('.')
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>
    const forged = Buffer.from(JSON.stringify({ ...claims, sub: 'someone-else' })).toString('base64url')
    expect(verifyPass(`${forged}.${signature}`, want(), keys)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('is refused when the signature was changed', () => {
    const [body, signature] = good.split('.')
    const flipped = Buffer.from(signature, 'base64url')
    const tampered = Buffer.from(flipped.map((byte, index) => (index === 0 ? byte ^ 1 : byte))).toString('base64url')
    expect(verifyPass(`${body}.${tampered}`, want(), keys)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('is refused when signed by a key that merely claims a pinned kid', () => {
    const impostor = makeSigner('k1')
    expect(verifyPass(impostor.mint({ iat: NOW, exp: NOW + 1000 }), want(), keys)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('is refused, cheaply, when it is not a token at all', () => {
    for (const junk of [undefined, null, 7, '', 'a', 'a.b.c', '.', 'x'.repeat(PASS_MAX_BYTES + 1), '!!!.???']) {
      expect(verifyPass(junk, want(), keys)).toEqual({ ok: false, reason: 'malformed' })
    }
  })
})

describe('keys from the registry', () => {
  it('refetches once for a kid it has not seen, and then knows it', async () => {
    const pinned = makeSigner('old')
    const rotated = makeSigner('new')
    const endpoint = keysEndpoint(() => ({ keys: [pinned.jwk, rotated.jwk], revoked: [] }))
    const keys = ring({ pinned: [pinned.jwk], keysUrl: 'https://keys.example/v2/keys', fetch: endpoint.fetcher })
    const token = rotated.mint({ iat: NOW, exp: NOW + 1000 })
    expect(verifyPass(token, want(), keys)).toEqual({ ok: false, reason: 'unknown_kid' })
    // A burst of the same unknown kid is still one fetch.
    expect(verifyPass(token, want(), keys)).toEqual({ ok: false, reason: 'unknown_kid' })
    await keys.settled()
    expect(endpoint.calls.count).toBe(1)
    expect(verifyPass(token, want(), keys).ok).toBe(true)
  })

  it('refetches for unknown kids at most once a minute', async () => {
    let now = NOW
    const signer = makeSigner('pinned')
    const endpoint = keysEndpoint(() => ({ keys: [signer.jwk], revoked: [] }))
    const keys = ring({ pinned: [signer.jwk], keysUrl: 'https://keys.example/v2/keys', fetch: endpoint.fetcher, now: () => now })
    const strangers = [makeSigner('a'), makeSigner('b'), makeSigner('c')]
    verifyPass(strangers[0].mint({ iat: now, exp: now + 1000 }), want('line', now), keys)
    await keys.settled()
    now += 59_999
    verifyPass(strangers[1].mint({ iat: now, exp: now + 1000 }), want('line', now), keys)
    await keys.settled()
    expect(endpoint.calls.count).toBe(1)
    now += 1
    verifyPass(strangers[2].mint({ iat: now, exp: now + 1000 }), want('line', now), keys)
    await keys.settled()
    expect(endpoint.calls.count).toBe(2)
  })

  it('reads the registry’s own /v2/keys shape: one jwk without a kid, and the revoked list', async () => {
    const signer = makeSigner('unused', false)
    const endpoint = keysEndpoint(() => ({ jwk: signer.jwk, revoked: [] }))
    const keys = ring({ keysUrl: 'https://keys.example/v2/keys', fetch: endpoint.fetcher })
    await keys.refresh()
    const token = signToken(passClaims({ kid: kidOf(signer.jwk), iat: NOW, exp: NOW + 1000 }), signer.privateKey)
    expect(verifyPass(token, want(), keys).ok).toBe(true)
  })

  it('makes no request at all without a keys url', () => {
    const keys = ring({ pinned: [] })
    expect(verifyPass(makeSigner('k').mint({ iat: NOW, exp: NOW + 1000 }), want(), keys)).toEqual({ ok: false, reason: 'unknown_kid' })
    expect(keys.status().fetches).toBe(0)
  })
})

describe('revocation', () => {
  const setup = () => {
    const signer = makeSigner('k1')
    const revoked: { ids: string[] } = { ids: [] }
    const endpoint = keysEndpoint(() => ({ keys: [signer.jwk], revoked: revoked.ids }))
    const keys = ring({ pinned: [signer.jwk], keysUrl: 'https://keys.example/v2/keys', fetch: endpoint.fetcher })
    return { signer, revoked, endpoint, keys }
  }

  it('refuses a pass whose sitting (sid) was revoked, once the list is polled', async () => {
    const { signer, revoked, keys } = setup()
    const token = signer.mint({ sid: 'sitting-1', iat: NOW, exp: NOW + 1000 })
    await keys.refresh()
    expect(verifyPass(token, want(), keys).ok).toBe(true)
    revoked.ids = ['sitting-1']
    // Before the poll the relay cannot know.
    expect(verifyPass(token, want(), keys).ok).toBe(true)
    await keys.refresh()
    expect(verifyPass(token, want(), keys)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('refuses a pass of a revoked device, and of a revoked jti', async () => {
    const { signer, revoked, keys } = setup()
    const byDevice = signer.mint({ iat: NOW, exp: NOW + 1000 })
    const byJti = signer.mint({ jti: 'jti-gone', dev: '99999999-8888-4777-8666-555555555555', mach: ['99999999-8888-4777-8666-555555555555'], iat: NOW, exp: NOW + 1000 })
    revoked.ids = [DESKTOP, 'jti-gone']
    await keys.refresh()
    expect(verifyPass(byDevice, want(), keys)).toEqual({ ok: false, reason: 'revoked' })
    expect(verifyPass(byJti, want(), keys)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('is polled on its own timer', async () => {
    const { signer, revoked, endpoint } = setup()
    const keys = ring({ pinned: [signer.jwk], keysUrl: 'https://keys.example/v2/keys', fetch: endpoint.fetcher, pollMs: 20 })
    const token = signer.mint({ sid: 'sitting-2', iat: NOW, exp: NOW + 1000 })
    revoked.ids = ['sitting-2']
    keys.start()
    try {
      const deadline = Date.now() + 2000
      const reason = (): unknown => {
        const verdict = verifyPass(token, want(), keys)
        return verdict.ok ? 'ok' : verdict.reason
      }
      while (reason() !== 'revoked' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5))
      expect(verifyPass(token, want(), keys)).toEqual({ ok: false, reason: 'revoked' })
      expect(endpoint.calls.count).toBeGreaterThanOrEqual(1)
    } finally {
      keys.stop()
    }
  })

  it('keeps the last list when a poll fails, rather than forgetting every revocation', async () => {
    const { signer, revoked, endpoint } = setup()
    revoked.ids = ['sitting-3']
    const broken = createKeyRing({
      pinned: [signer.jwk],
      keysUrl: 'https://keys.example/v2/keys',
      pollMs: 60_000,
      now: () => NOW,
      fetch: (async () => {
        throw new Error('network down')
      }) as unknown as typeof fetch
    })
    expect(await broken.refresh()).toBe(false)
    expect(broken.status().lastError).toMatch(/network down/)
    // The ring that had a list keeps it through a failure of its own.
    const flaky = { fail: false }
    const once = createKeyRing({
      pinned: [signer.jwk],
      keysUrl: 'https://keys.example/v2/keys',
      pollMs: 60_000,
      now: () => NOW,
      fetch: (async (...args: Parameters<typeof fetch>) => {
        if (flaky.fail) return new Response('<html>oops</html>', { status: 502 })
        return endpoint.fetcher(...args)
      }) as unknown as typeof fetch
    })
    await once.refresh()
    flaky.fail = true
    expect(await once.refresh()).toBe(false)
    const token = signer.mint({ sid: 'sitting-3', iat: NOW, exp: NOW + 1000 })
    expect(verifyPass(token, want(), once)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('keeps a pass that verified before its sitting was revoked from standing after', async () => {
    const { signer, revoked, keys } = setup()
    await keys.refresh()
    const verdict = verifyPass(signer.mint({ sid: 'sitting-held', iat: NOW, exp: NOW + 1000 }), want(), keys)
    if (!verdict.ok) throw new Error(verdict.reason)
    expect(passStanding(verdict.claims, NOW, keys)).toBeNull()
    revoked.ids = ['sitting-held']
    await keys.refresh()
    expect(passStanding(verdict.claims, NOW, keys)).toBe('revoked')
  })

  it('says a held pass ran out once its expiry and the skew are past, and when its key is gone', async () => {
    const signer = makeSigner('k-held')
    const rotated: { keys: object[] } = { keys: [signer.jwk] }
    const keys = ring({ keysUrl: 'https://keys.example/v2/keys', fetch: keysEndpoint(() => ({ keys: rotated.keys, revoked: [] })).fetcher })
    await keys.refresh()
    const verdict = verifyPass(signer.mint({ iat: NOW, exp: NOW + 1000 }), want(), keys)
    if (!verdict.ok) throw new Error(verdict.reason)
    expect(passStanding(verdict.claims, NOW + 1000 + PASS_SKEW_MS, keys)).toBeNull()
    expect(passStanding(verdict.claims, NOW + 1001 + PASS_SKEW_MS, keys)).toBe('expired')
    rotated.keys = [makeSigner('k-next').jwk]
    await keys.refresh()
    expect(passStanding(verdict.claims, NOW, keys)).toBe('unknown_kid')
  })

  it('reports the registry’s clock against its own', async () => {
    const signer = makeSigner('k1')
    const endpoint = keysEndpoint(
      () => ({ keys: [signer.jwk], revoked: [] }),
      () => new Date(NOW + 5_000).toUTCString()
    )
    const keys = ring({ keysUrl: 'https://keys.example/v2/keys', fetch: endpoint.fetcher })
    await keys.refresh()
    expect(keys.status().skewMs).toBe(5_000)
    expect(keys.status().fetchedAt).toBe(NOW)
  })
})

describe('a revocation list that has not come, or is old', () => {
  const KEYS_URL = 'https://keys.example/v2/keys'

  it('refuses every pass until the keys url has answered once, though the key is pinned', async () => {
    const signer = makeSigner('k1')
    const endpoint = keysEndpoint(() => ({ keys: [signer.jwk], revoked: [] }))
    const keys = ring({ pinned: [signer.jwk], keysUrl: KEYS_URL, fetch: endpoint.fetcher })
    const token = signer.mint({ iat: NOW, exp: NOW + 1000 })
    expect(verifyPass(token, want(), keys)).toEqual({ ok: false, reason: 'revocations_stale' })
    await keys.settled()
    // Asking was also asking the registry again.
    expect(endpoint.calls.count).toBe(1)
    expect(verifyPass(token, want(), keys).ok).toBe(true)
  })

  it('refuses every pass once the last list is older than maxStaleMs, and takes them again when a new one comes', async () => {
    let now = NOW
    const signer = makeSigner('k1')
    const registry = { up: true }
    const keys = ring({
      pinned: [signer.jwk],
      keysUrl: KEYS_URL,
      maxStaleMs: 300_000,
      now: () => now,
      fetch: (async () => {
        if (!registry.up) throw new Error('registry unreachable')
        return new Response(JSON.stringify({ keys: [signer.jwk], revoked: [] }))
      }) as unknown as typeof fetch
    })
    await keys.refresh()
    registry.up = false
    now += 300_000
    expect(verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys).ok).toBe(true)
    now += 1
    expect(verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys)).toEqual({ ok: false, reason: 'revocations_stale' })
    expect(keys.status()).toMatchObject({ fresh: false })
    await keys.settled()
    expect(keys.status().lastError).toMatch(/registry unreachable/)
    registry.up = true
    await keys.refresh()
    expect(keys.status()).toMatchObject({ fresh: true })
    expect(verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys).ok).toBe(true)
  })

  it('asks the registry again while it is stale, at most once a minute', async () => {
    let now = NOW
    const signer = makeSigner('k1')
    const calls = { count: 0 }
    const keys = ring({
      pinned: [signer.jwk],
      keysUrl: KEYS_URL,
      now: () => now,
      fetch: (async () => {
        calls.count += 1
        throw new Error('down')
      }) as unknown as typeof fetch
    })
    const ask = (): unknown => verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys)
    ask()
    ask()
    await keys.settled()
    expect(calls.count).toBe(1)
    now += 59_999
    ask()
    await keys.settled()
    expect(calls.count).toBe(1)
    now += 1
    ask()
    await keys.settled()
    expect(calls.count).toBe(2)
  })

  it('admits nothing on a feed that says it is incomplete, though the key is pinned and the last feed was whole', async () => {
    let now = NOW
    const signer = makeSigner('k1')
    const feed: { complete: boolean } = { complete: true }
    const keys = ring({
      pinned: [signer.jwk],
      keysUrl: KEYS_URL,
      requireFeed: true,
      now: () => now,
      fetch: keysEndpoint(() =>
        feed.complete
          ? { keys: [signer.jwk], revoked: [], complete: true, windowMs: 780_000, at: now }
          : { keys: [], revoked: ['newest-only'], complete: false, windowMs: 780_000, at: now }
      ).fetcher
    })
    expect(await keys.refresh()).toBe(true)
    expect(verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys).ok).toBe(true)
    feed.complete = false
    now += 1000
    expect(await keys.refresh()).toBe(false)
    expect(keys.status()).toMatchObject({ fresh: false, withdrawn: true })
    expect(keys.status().lastError).toMatch(/incomplete/)
    expect(verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys)).toEqual({ ok: false, reason: 'revocations_stale' })
    // Being refused asked the registry again; that answer was incomplete too.
    await keys.settled()
    expect(keys.status().withdrawn).toBe(true)
    feed.complete = true
    now += 1000
    expect(await keys.refresh()).toBe(true)
    expect(keys.status()).toMatchObject({ fresh: true, withdrawn: false })
    expect(verifyPass(signer.mint({ iat: now, exp: now + 1000 }), want('line', now), keys).ok).toBe(true)
  })

  it('rejects incomplete even from a ring that also reads the older /v2/keys shape', async () => {
    const signer = makeSigner('k1')
    const keys = ring({
      pinned: [signer.jwk],
      keysUrl: KEYS_URL,
      fetch: keysEndpoint(() => ({ keys: [], revoked: [], complete: false, windowMs: 780_000, at: NOW })).fetcher
    })
    expect(await keys.refresh()).toBe(false)
    expect(verifyPass(signer.mint({ iat: NOW, exp: NOW + 1000 }), want(), keys)).toEqual({ ok: false, reason: 'revocations_stale' })
  })

  it('takes, from the relay feed, only a whole feed: the older /v2/keys shape is not one', async () => {
    const signer = makeSigner('k1')
    const keys = ring({ pinned: [signer.jwk], keysUrl: KEYS_URL, requireFeed: true, fetch: keysEndpoint(() => ({ keys: [signer.jwk], revoked: [] })).fetcher })
    expect(await keys.refresh()).toBe(false)
    expect(keys.status().lastError).toMatch(/relay feed/)
    expect(verifyPass(signer.mint({ iat: NOW, exp: NOW + 1000 }), want(), keys)).toEqual({ ok: false, reason: 'revocations_stale' })
  })

  it('refuses a feed that is old, from the future, or older than one it already read (a cache or a replay)', async () => {
    let now = NOW
    const signer = makeSigner('k1')
    const served: { at: number } = { at: NOW }
    const keys = ring({
      pinned: [signer.jwk],
      keysUrl: KEYS_URL,
      requireFeed: true,
      now: () => now,
      fetch: keysEndpoint(() => ({ keys: [signer.jwk], revoked: [], complete: true, windowMs: 780_000, at: served.at })).fetcher
    })
    expect(await keys.refresh()).toBe(true)
    // An answer older than one already taken: a replay, or a cache gone back in time.
    served.at = NOW - 1
    expect(await keys.refresh()).toBe(false)
    expect(keys.status().lastError).toMatch(/older than/)
    // Written longer ago than FEED_MAX_AGE_MS by the time it arrived.
    now = NOW + FEED_MAX_AGE_MS + 1
    served.at = NOW
    expect(await keys.refresh()).toBe(false)
    expect(keys.status().lastError).toMatch(/old/)
    // Written further ahead than the skew the relay forgives.
    served.at = now + PASS_SKEW_MS + 1
    expect(await keys.refresh()).toBe(false)
    expect(keys.status().lastError).toMatch(/future/)
    served.at = now
    expect(await keys.refresh()).toBe(true)
  })

  it('refuses a feed whose fields are not what the registry writes', async () => {
    const signer = makeSigner('k1')
    for (const bad of [
      { keys: [signer.jwk], revoked: [], complete: 'yes', windowMs: 780_000, at: NOW },
      { keys: [signer.jwk], revoked: [], complete: true, windowMs: -1, at: NOW },
      { keys: [signer.jwk], revoked: [], complete: true, windowMs: 780_000, at: 'now' }
    ]) {
      const keys = ring({ pinned: [signer.jwk], keysUrl: KEYS_URL, requireFeed: true, fetch: keysEndpoint(() => bad).fetcher })
      expect(await keys.refresh(), JSON.stringify(bad)).toBe(false)
    }
  })

  it('is no wait at all for a ring that has no keys url (a test box: the config must say so)', () => {
    const signer = makeSigner('k1')
    const keys = ring({ pinned: [signer.jwk] })
    expect(verifyPass(signer.mint({ iat: NOW, exp: NOW + 1000 }), want(), keys).ok).toBe(true)
    expect(keys.status()).toMatchObject({ fresh: true, fetches: 0 })
  })
})
