import { describe, expect, it } from 'vitest'
import { createKeyRing, parseKeysDocument } from '../src/keys'
import { createAuth } from '../src/auth'
import { NOW, keysFetch, makeSigner } from './support/pass-kit'

const URL = 'https://api.example/v2/keys'

describe('the keys document', () => {
  it('reads the registry’s { jwk, revoked } and the { keys: [...] } shape, by kid and by thumbprint', () => {
    const a = makeSigner()
    const b = makeSigner('reg-b')
    const doc = parseKeysDocument({ jwk: a.jwk, keys: [b.jwk], revoked: ['j1', 7] })
    expect(doc?.revoked).toEqual(new Set(['j1']))
    expect(doc?.keys.has('reg-b')).toBe(true)
    expect(doc?.keys.size).toBe(3)
  })

  it('is not a document without a revoked list or with no usable key', () => {
    expect(parseKeysDocument({ jwk: makeSigner().jwk })).toBeNull()
    expect(parseKeysDocument({ jwk: { kty: 'RSA' }, revoked: [] })).toBeNull()
    expect(parseKeysDocument([])).toBeNull()
  })
})

describe('the key ring', () => {
  it('fetches once and caches for its ttl, then fetches again', async () => {
    let now = NOW
    const signer = makeSigner()
    const source = keysFetch(() => ({ jwk: signer.jwk, revoked: [] }))
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 3_600_000, refetchMinMs: 10_000, fetch: source.fetch, now: () => now })
    await ring.current()
    await ring.current()
    expect(source.calls()).toBe(1)
    now += 301_000
    await ring.current()
    await ring.settled()
    expect(source.calls()).toBe(2)
  })

  it('keeps the last good document when a fetch fails, and refuses everything once it is too old', async () => {
    let now = NOW
    let fail = false
    const signer = makeSigner()
    const source = keysFetch(() => (fail ? new Error('down') : { jwk: signer.jwk, revoked: [] }))
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 3_600_000, refetchMinMs: 10_000, fetch: source.fetch, now: () => now })
    expect(await ring.current()).not.toBeNull()
    fail = true
    now += 600_000
    expect(await ring.current()).not.toBeNull()
    now += 3_600_000
    expect(await ring.current()).toBeNull()
  })

  it('refuses everything once the list could not be refreshed for over ten minutes (fail closed)', async () => {
    let now = NOW
    let fail = false
    const signer = makeSigner()
    const source = keysFetch(() => (fail ? new Error('down') : { jwk: signer.jwk, revoked: [] }))
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 10_000, fetch: source.fetch, now: () => now })
    expect(await ring.current()).not.toBeNull()
    fail = true
    now += 590_000
    expect(await ring.current()).not.toBeNull()
    now += 20_000
    expect(await ring.current()).toBeNull()
  })

  it('stops reading a keys document past its size limit, without taking it', async () => {
    let pulled = 0
    const signer = makeSigner()
    const huge = (async () => {
      const head = new TextEncoder().encode(`{"jwk":${JSON.stringify(signer.jwk)},"revoked":[`)
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(head),
        pull: (controller) => {
          pulled += 1
          controller.enqueue(new TextEncoder().encode('"' + 'x'.repeat(65_000) + '",'))
        }
      })
      return new Response(body, { status: 200 })
    }) as unknown as typeof fetch
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 10_000, fetch: huge, now: () => NOW, maxBytes: 1024 * 1024 })
    expect(await ring.current()).toBeNull()
    expect(pulled).toBeLessThan(40)
  })

  it('answers null before any document arrived', async () => {
    const source = keysFetch(() => new Error('down'))
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 3_600_000, refetchMinMs: 10_000, fetch: source.fetch, now: () => NOW })
    expect(await ring.current()).toBeNull()
  })
})

describe('auth', () => {
  const setup = (doc: () => unknown) => {
    const source = keysFetch(doc)
    let now = NOW
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 3_600_000, refetchMinMs: 30_000, fetch: source.fetch, now: () => now })
    return { source, auth: createAuth(ring, () => now), tick: (ms: number) => void (now += ms) }
  }

  it('takes the pass from Authorization: Bearer or from x-api-key', async () => {
    const signer = makeSigner()
    const { auth } = setup(() => ({ jwk: signer.jwk, revoked: [] }))
    expect(await auth.check({ authorization: `Bearer ${signer.mint()}` })).toMatchObject({ sub: 'ada' })
    expect(await auth.check({ 'x-api-key': signer.mint() })).toMatchObject({ sub: 'ada' })
    expect(await auth.check({ authorization: 'Bearer nope', 'x-api-key': signer.mint() })).toMatchObject({ sub: 'ada' })
    expect(await auth.check({})).toBeNull()
  })

  it('refetches the keys when a pass names a key it does not know (a rotation), at most once in the throttle', async () => {
    const old = makeSigner()
    const rotated = makeSigner('reg-2')
    let published = old
    const { auth, source, tick } = setup(() => ({ jwk: published.jwk, revoked: [] }))
    expect(await auth.check({ authorization: `Bearer ${old.mint()}` })).not.toBeNull()
    tick(31_000)
    published = rotated
    expect(await auth.check({ authorization: `Bearer ${rotated.mint()}` })).toMatchObject({ sub: 'ada' })
    expect(source.calls()).toBe(2)
    const stranger = makeSigner('reg-3')
    expect(await auth.check({ authorization: `Bearer ${stranger.mint()}` })).toBeNull()
    expect(await auth.check({ authorization: `Bearer ${stranger.mint()}` })).toBeNull()
    expect(source.calls()).toBe(2)
  })

  it('refuses a revoked pass the registry published', async () => {
    const signer = makeSigner()
    const pass = signer.mint({ jti: 'stolen' })
    const { auth } = setup(() => ({ jwk: signer.jwk, revoked: ['stolen'] }))
    expect(await auth.check({ authorization: `Bearer ${pass}` })).toBeNull()
  })
})
