// THE RELAY NODE'S TURN ANSWER, AS BOTH ENDS OF THE DIRECT LINK READ IT
// (shared/turn-grant.ts): what is taken, what the Mac keeps (one plain-UDP
// TURN url), what the phone keeps (STUN only), and the cache that asks the
// node once per node until 80% of the credential's life.
import { describe, expect, it } from 'vitest'
import { readTurnGrant, relayServerFor, stunServersFor, TURN_REUSE_UNTIL } from '../src/shared/turn-grant'
import { createTurnGrantCache, TURN_NOT_OFFERED_MS, TURN_RETRY_MIN_MS } from '../src/shared/turn-grant-cache'

const URLS = ['stun:relay-hkg.cookrew.dev:3478', 'turn:relay-hkg.cookrew.dev:3478?transport=udp', 'turns:relay-hkg.cookrew.dev:5349?transport=tcp']
const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  iceServers: [{ urls: URLS, username: '1764400000:0123456789abcdef', credential: 'c3VwZXJzZWNyZXQ=' }],
  username: '1764400000:0123456789abcdef',
  credential: 'c3VwZXJzZWNyZXQ=',
  ttlSeconds: 900,
  ...over
})
const json = (status: number, value: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })

describe('readTurnGrant', () => {
  it('takes the node answer and is reused until 80% of its ttl from arrival', () => {
    const grant = readTurnGrant(body(), 1_000)
    expect(grant?.servers).toEqual([{ urls: URLS, username: '1764400000:0123456789abcdef', credential: 'c3VwZXJzZWNyZXQ=' }])
    expect(grant?.reuseUntil).toBe(1_000 + 900_000 * TURN_REUSE_UNTIL)
  })

  it('refuses what is not a TURN answer', () => {
    expect(readTurnGrant(null, 0)).toBeNull()
    expect(readTurnGrant([], 0)).toBeNull()
    expect(readTurnGrant(body({ ttlSeconds: 5 }), 0)).toBeNull()
    expect(readTurnGrant(body({ ttlSeconds: '900' }), 0)).toBeNull()
    expect(readTurnGrant(body({ iceServers: [] }), 0)).toBeNull()
    expect(readTurnGrant(body({ iceServers: [{ urls: ['http://evil.example/'], username: 'u', credential: 'c' }] }), 0)).toBeNull()
    expect(readTurnGrant(body({ iceServers: [{ urls: URLS, username: 7, credential: 'c' }] }), 0)).toBeNull()
  })

  it('takes a single url string as the browsers do, and drops a bad url beside good ones', () => {
    const one = readTurnGrant(body({ iceServers: [{ urls: 'turn:relay-hkg.cookrew.dev:3478', username: 'u', credential: 'c' }] }), 0)
    expect(one?.servers[0].urls).toEqual(['turn:relay-hkg.cookrew.dev:3478'])
    const mixed = readTurnGrant(body({ iceServers: [{ urls: ['turn:a.example:3478', 'turn:a.example:3478 bad'], username: 'u', credential: 'c' }] }), 0)
    expect(mixed?.servers[0].urls).toEqual(['turn:a.example:3478'])
  })
})

describe('relayServerFor (the Mac)', () => {
  it('keeps only the first plain-UDP TURN url: no stun (no public address of the Mac), no turns', () => {
    const grant = readTurnGrant(body(), 0)!
    expect(relayServerFor(grant)).toEqual({
      urls: ['turn:relay-hkg.cookrew.dev:3478?transport=udp'],
      username: '1764400000:0123456789abcdef',
      credential: 'c3VwZXJzZWNyZXQ='
    })
  })

  it('is none when the node offers only TLS or STUN', () => {
    const grant = readTurnGrant(body({ iceServers: [{ urls: ['stun:a.example:3478', 'turns:a.example:5349?transport=tcp'], username: 'u', credential: 'c' }] }), 0)!
    expect(relayServerFor(grant)).toBeNull()
  })
})

describe('stunServersFor (the phone)', () => {
  it('is STUN only, never a credential: the phone needs its public address, not an allocation', () => {
    const grant = readTurnGrant(body(), 0)!
    expect(stunServersFor(grant)).toEqual([{ urls: ['stun:relay-hkg.cookrew.dev:3478'] }])
  })

  it('derives STUN from a plain TURN url when the node lists none', () => {
    const grant = readTurnGrant(body({ iceServers: [{ urls: URLS.slice(1), username: 'u', credential: 'c' }] }), 0)!
    expect(stunServersFor(grant)).toEqual([{ urls: ['stun:relay-hkg.cookrew.dev:3478'] }])
  })
})

describe('createTurnGrantCache', () => {
  it('asks once per node however many wait, and reuses until 80% of the ttl', async () => {
    let at = 0
    let asks = 0
    const cache = createTurnGrantCache({ now: () => at })
    const ask = async (): Promise<Response> => {
      asks += 1
      return json(200, body())
    }
    const [a, b] = await Promise.all([cache.get('hkg-1', ask), cache.get('hkg-1', ask)])
    expect(a).not.toBeNull()
    expect(b).toBe(a)
    expect(asks).toBe(1)
    at = 900_000 * TURN_REUSE_UNTIL - 1
    await cache.get('hkg-1', ask)
    expect(asks).toBe(1)
    at = 900_000 * TURN_REUSE_UNTIL
    await cache.get('hkg-1', ask)
    expect(asks).toBe(2)
  })

  it('waits out a 429 by its retry-after, then asks again', async () => {
    let at = 0
    let asks = 0
    const cache = createTurnGrantCache({ now: () => at })
    const busy = async (): Promise<Response> => {
      asks += 1
      return json(429, { error: 'too_many_requests' }, { 'retry-after': '20' })
    }
    expect(await cache.get('hkg-1', busy)).toBeNull()
    at = 19_999
    expect(await cache.get('hkg-1', busy)).toBeNull()
    expect(asks).toBe(1)
    at = 20_000
    await cache.get('hkg-1', busy)
    expect(asks).toBe(2)
  })

  it('backs off on a failure, a missing pass or a throw, and waits long on a node with no TURN', async () => {
    let at = 0
    const cache = createTurnGrantCache({ now: () => at, random: () => 1 })
    expect(await cache.get('a', async () => null)).toBeNull()
    expect(cache.waitMs('a')).toBe(TURN_RETRY_MIN_MS)
    expect(await cache.get('b', async () => Promise.reject(new Error('offline')))).toBeNull()
    expect(cache.waitMs('b')).toBe(TURN_RETRY_MIN_MS)
    expect(await cache.get('c', async () => json(404, {}))).toBeNull()
    expect(cache.waitMs('c')).toBe(TURN_NOT_OFFERED_MS)
    expect(await cache.get('d', async () => json(200, { nope: true }))).toBeNull()
    expect(cache.waitMs('d')).toBeGreaterThan(0)
  })

  it('clear forgets every grant and every wait', async () => {
    const cache = createTurnGrantCache({ now: () => 0 })
    await cache.get('a', async () => null)
    cache.clear()
    expect(cache.waitMs('a')).toBe(0)
  })
})
