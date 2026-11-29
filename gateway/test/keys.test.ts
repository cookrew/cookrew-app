import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { MODEL_KEYS_MAX_ENTRIES } from '../../src/shared/cloud'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import { createKeyRing, modelKeysOf } from '../src/keys'
import { createAuth } from '../src/auth'
import { NOW, keysFetch, makeSigner, signClaims } from './support/pass-kit'

const URL = 'https://api.example/v2/keys/models'
const S = Math.floor(NOW / 1000)

describe('the model keys document (GET /v2/keys/models)', () => {
  it('reads a document built the way the registry builds it, and admits a pass minted the way it mints one', async () => {
    // registry/src/v2-cloud-routes.ts · modelKeys and v2-tokens.ts · mintModelPass, at 61b34c09.
    const pair = generateKeyPairSync('ed25519')
    const jwk = pair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>
    const kid = jwkThumbprint(jwk) as string
    const document = JSON.parse(JSON.stringify({ kid, jwk, revoked: [{ jti: 'gone', exp: S + 600 }] }))
    const claims = { scope: 'models', aud: 'cookrew-models', sub: 'ada', dev: '6f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', jti: 'j-1', iat: S - 60, exp: S - 60 + 86_400, kid }
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 30_000, fetch: keysFetch(() => document).fetch, now: () => NOW })
    const auth = createAuth(ring, () => NOW)
    expect(await auth.check({ authorization: `Bearer ${signClaims(claims, pair.privateKey)}` })).toMatchObject({ sub: 'ada', kid })
    expect(await auth.check({ authorization: `Bearer ${signClaims({ ...claims, jti: 'gone' }, pair.privateKey)}` })).toBeNull()
  })

  it('refuses the older /v2/keys shape: it is not a model keys document', () => {
    const signer = makeSigner()
    expect(modelKeysOf({ jwk: signer.jwk, revoked: ['j1'] }, NOW)).toBeNull()
    expect(modelKeysOf({ kid: signer.kid, jwk: signer.jwk, revoked: ['j1'] }, NOW)).toBeNull()
  })

  it('refuses a document whose kid is not the thumbprint of its jwk, or whose jwk is not Ed25519', () => {
    const signer = makeSigner()
    const other = makeSigner()
    expect(modelKeysOf(signer.doc(), NOW)).not.toBeNull()
    expect(modelKeysOf({ ...signer.doc(), kid: other.kid }, NOW)).toBeNull()
    expect(modelKeysOf({ kid: 'x', jwk: { kty: 'RSA', n: 'a', e: 'AQAB' }, revoked: [] }, NOW)).toBeNull()
  })

  it('holds a revoked entry until its exp, and drops it after', () => {
    const signer = makeSigner()
    const read = modelKeysOf(signer.doc([{ jti: 'live', exp: S + 1 }, { jti: 'past', exp: S - 1 }, { jti: 'now', exp: S }]), NOW)
    expect(read?.revoked).toEqual(new Set(['live']))
  })

  it('refuses a list longer than the contract allows', () => {
    const signer = makeSigner()
    const long = Array.from({ length: MODEL_KEYS_MAX_ENTRIES + 1 }, (_, i) => ({ jti: `j${i}`, exp: S + 600 }))
    expect(modelKeysOf(signer.doc(long), NOW)).toBeNull()
  })
})

describe('the key ring', () => {
  it('fetches once and caches for its ttl, then fetches again', async () => {
    let now = NOW
    const signer = makeSigner()
    const source = keysFetch(() => signer.doc())
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 10_000, fetch: source.fetch, now: () => now })
    await ring.current()
    await ring.current()
    expect(source.calls()).toBe(1)
    now += 301_000
    await ring.current()
    await ring.settled()
    expect(source.calls()).toBe(2)
  })

  it('refuses everything once the list could not be refreshed for over ten minutes (fail closed)', async () => {
    let now = NOW
    let fail = false
    const signer = makeSigner()
    const source = keysFetch(() => (fail ? new Error('down') : signer.doc()))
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
      const head = new TextEncoder().encode(`{"kid":"${signer.kid}","jwk":${JSON.stringify(signer.jwk)},"revoked":[`)
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(head),
        pull: (controller) => {
          pulled += 1
          controller.enqueue(new TextEncoder().encode('{"jti":"' + 'x'.repeat(65_000) + '","exp":1},'))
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
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 10_000, fetch: source.fetch, now: () => NOW })
    expect(await ring.current()).toBeNull()
  })
})

describe('auth', () => {
  const setup = (doc: () => unknown) => {
    const source = keysFetch(doc)
    let now = NOW
    const ring = createKeyRing({ url: URL, ttlMs: 300_000, maxStaleMs: 600_000, refetchMinMs: 30_000, fetch: source.fetch, now: () => now })
    return { source, auth: createAuth(ring, () => now), tick: (ms: number) => void (now += ms) }
  }

  it('takes the pass from Authorization: Bearer or from x-api-key', async () => {
    const signer = makeSigner()
    const { auth } = setup(() => signer.doc())
    expect(await auth.check({ authorization: `Bearer ${signer.mint()}` })).toMatchObject({ sub: 'ada' })
    expect(await auth.check({ 'x-api-key': signer.mint() })).toMatchObject({ sub: 'ada' })
    expect(await auth.check({ authorization: 'Bearer nope', 'x-api-key': signer.mint() })).toMatchObject({ sub: 'ada' })
    expect(await auth.check({})).toBeNull()
  })

  it('refetches when a pass names a kid it does not hold (a rotation), at most once in the throttle, and refuses when still none matches', async () => {
    const old = makeSigner()
    const rotated = makeSigner()
    let published = old
    const { auth, source, tick } = setup(() => published.doc())
    expect(await auth.check({ authorization: `Bearer ${old.mint()}` })).not.toBeNull()
    tick(31_000)
    published = rotated
    expect(await auth.check({ authorization: `Bearer ${rotated.mint()}` })).toMatchObject({ sub: 'ada', kid: rotated.kid })
    expect(source.calls()).toBe(2)
    const stranger = makeSigner()
    expect(await auth.check({ authorization: `Bearer ${stranger.mint()}` })).toBeNull()
    expect(await auth.check({ authorization: `Bearer ${stranger.mint()}` })).toBeNull()
    expect(source.calls()).toBe(2)
  })

  it('refuses a pass whose kid is not the document’s, even signed with the document’s key', async () => {
    const signer = makeSigner()
    const { auth } = setup(() => signer.doc())
    expect(await auth.check({ authorization: `Bearer ${signer.mint({ kid: makeSigner().kid })}` })).toBeNull()
    expect(await auth.check({ authorization: `Bearer ${signer.mint({}, ['kid'])}` })).toBeNull()
  })

  it('refuses a pass the registry published as revoked ({ jti, exp })', async () => {
    const signer = makeSigner()
    const pass = signer.mint({ jti: 'stolen' })
    const { auth } = setup(() => signer.doc([{ jti: 'stolen', exp: S + 3600 }]))
    expect(await auth.check({ authorization: `Bearer ${pass}` })).toBeNull()
  })
})
