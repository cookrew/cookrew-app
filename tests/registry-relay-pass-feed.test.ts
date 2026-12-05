import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import path from 'node:path'
import {
  RELAY_FEED_BYTES_MAX,
  RELAY_FEED_IDS_MAX,
  RELAY_FEED_MARGIN_MS,
  RELAY_FEED_PATH,
  RELAY_PASS_TTL_MS,
  RELAY_REVOKED_WINDOW_MS,
  relayFeed
} from '../registry/src/v2-relay-pass'
import { REVOKED_MAX } from '../registry/src/v2-accounts'
import { createKeyRing, KEYS_DOC_MAX_BYTES } from '../relay/src/keys'
import { PASS_SKEW_MS, verifyPass } from '../relay/src/pass'
import { createPassGate } from '../relay/src/gate-pass'
import { callerRequest, claimsOf, lineRequest, PASS_PATH, relayPassWorld, WORLD_START, type RelayPassWorld } from './registry-relay-pass-world'

/**
 * THE RELAY'S OWN REVOCATION FEED: GET /v2/relay/keys.
 *
 * /v2/keys lists every id taken back for a month and grows past the 1 MiB a
 * relay will read (relay/src/keys.ts · KEYS_DOC_MAX_BYTES), at which point a
 * relay keeps its last good list for ever. A relay pass lives ten minutes, so
 * a relay needs only the ids taken back while a pass minted before then could
 * still be admitted somewhere: this feed is that window, in the document shape
 * the relay already reads, and bounded. When the window itself will not fit,
 * the feed withdraws the key rather than drop a live revocation.
 */

const nodes = ['fra-1']
let world: RelayPassWorld
let n = 0
// Not hex: "its name nowhere" reads the whole feed, and `fed3` turned up
// inside a revoked device's random UUID (5f1d15ad-…-18365fed3b46), CI 12-04.
const name = (): string => `feedwhom${++n}`

beforeAll(async () => {
  world = await relayPassWorld({ relay: { nodes, feedCacheMs: 0 } })
})
afterAll(async () => world.close())

const feedOf = async (w: RelayPassWorld = world) => {
  const response = await fetch(`${w.origin}${RELAY_FEED_PATH}`)
  return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown>, bytes: Number(response.headers.get('content-length')) }
}

const relayAt = async (w: RelayPassWorld = world) => {
  const keys = createKeyRing({ pinned: [], keysUrl: `${w.origin}${RELAY_FEED_PATH}`, pollMs: 3_600_000, now: () => w.clock })
  const gate = createPassGate({ keys, nodeId: 'fra-1', consoleOrigin: null, now: () => w.clock })
  return { keys, gate }
}

const mint = async (token: string, role: 'line' | 'caller', w: RelayPassWorld = world): Promise<string> => {
  const out = await w.post(token, { node: 'fra-1', role })
  expect(out.status, JSON.stringify(out.body)).toBe(201)
  return out.body.pass as string
}

const at = async <T>(w: RelayPassWorld, when: number, run: () => Promise<T>): Promise<T> => {
  const start = w.clock
  w.clock = when
  try {
    return await run()
  } finally {
    w.clock = start
  }
}

describe('the window: a pass’s whole life at any relay, from the moment its id was taken back', () => {
  it('is the pass’s ten minutes, the relay’s skew at both ends, and a margin', () => {
    expect(RELAY_REVOKED_WINDOW_MS).toBe(RELAY_PASS_TTL_MS + 2 * PASS_SKEW_MS + RELAY_FEED_MARGIN_MS)
  })

  it('every bound stays under what a relay will read', () => {
    expect(RELAY_FEED_BYTES_MAX).toBeLessThan(KEYS_DOC_MAX_BYTES)
    // Ids at their longest (a uuid, quoted, a comma) fill the count before the bytes.
    expect(RELAY_FEED_IDS_MAX * 39 + 4096).toBeLessThan(RELAY_FEED_BYTES_MAX)
  })

  it('pure: keeps ids taken back within the window, newest first, and drops the rest', () => {
    const now = WORLD_START
    const feed = relayFeed({
      jwk: { kty: 'OKP', crv: 'Ed25519', x: 'x' },
      kid: 'k',
      revocations: [
        { id: 'old', at: now - RELAY_REVOKED_WINDOW_MS - 1 },
        { id: 'edge', at: now - RELAY_REVOKED_WINDOW_MS },
        { id: 'new', at: now },
        { id: 'new', at: now - 5 }
      ],
      now
    })
    expect(feed.complete).toBe(true)
    expect(feed.body).toMatchObject({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'x', kid: 'k' }], revoked: ['new', 'edge'], complete: true, windowMs: RELAY_REVOKED_WINDOW_MS })
    expect(feed.body).not.toHaveProperty('retired')
  })

  it('pure: a window that will not fit withdraws the key instead of dropping an id', () => {
    const now = WORLD_START
    const revocations = Array.from({ length: RELAY_FEED_IDS_MAX + 1 }, (_, i) => ({ id: randomUUID(), at: now - i }))
    const feed = relayFeed({ jwk: { kty: 'OKP', crv: 'Ed25519', x: 'x' }, kid: 'k', revocations, now })
    expect(feed.complete).toBe(false)
    expect(feed.body.keys).toEqual([])
    expect(feed.body.complete).toBe(false)
    expect(Buffer.byteLength(JSON.stringify(feed.body))).toBeLessThanOrEqual(RELAY_FEED_BYTES_MAX)
  })
})

describe('GET /v2/relay/keys, read by the relay’s own key ring', () => {
  it('answers the document shape a relay reads, the key named as passes name it, and no retired digests', async () => {
    const feed = await feedOf()
    expect(feed.status).toBe(200)
    expect(feed.headers.get('cache-control')).toBe('private, no-store')
    expect(feed.body).toMatchObject({ keys: [{ ...world.v2.tokens.publicKeyJwk(), kid: world.v2.tokens.relayKeyId() }], complete: true })
    expect(feed.body).not.toHaveProperty('retired')
    const desk = await world.account(name())
    const pass = await mint(desk.token, 'line')
    const { keys, gate } = await relayAt()
    expect(await keys.refresh()).toBe(true)
    expect(gate.line(lineRequest(pass))).not.toBeNull()
  })

  it('a sign-out reaches the feed; the id leaves only once no pass minted before it can be admitted', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const pass = await mint(phone.token, 'caller')
    const sid = claimsOf(pass).sid as string
    const revokedAt = world.clock
    await fetch(`${world.origin}/v2/sessions/current`, { method: 'DELETE', headers: { authorization: `Bearer ${phone.token}` } })
    expect((await feedOf()).body.revoked).toContain(sid)
    const { keys } = await relayAt()
    await keys.refresh()
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'caller', now: world.clock }, keys)).toEqual({ ok: false, reason: 'revoked' })
    const last = revokedAt + RELAY_REVOKED_WINDOW_MS
    expect((await at(world, last, () => feedOf())).body.revoked).toContain(sid)
    expect((await at(world, last + 1, () => feedOf())).body.revoked).not.toContain(sid)
    // By then the pass is refused for its age by a relay a whole skew behind the registry.
    const exp = claimsOf(pass).exp as number
    expect(exp + PASS_SKEW_MS < last + 1 - PASS_SKEW_MS).toBe(true)
  })

  it('a deleted account: its devices, sessions and sittings are in the feed, its name nowhere', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const line = await mint(desk.token, 'line')
    const caller = await mint(phone.token, 'caller')
    // A renewed session: its jti is new and its sitting is the sign-in's.
    const renewed = world.v2.accounts.startSession(desk.username, phone.deviceId, { sitting: 'sitting-of-a-renewal' })
    expect(renewed).not.toBeNull()
    expect(world.v2.accounts.close(desk.username)).toBe(true)
    const feed = await feedOf()
    const revoked = feed.body.revoked as string[]
    for (const id of [desk.deviceId, phone.deviceId, desk.jti, phone.jti, renewed?.jti, 'sitting-of-a-renewal']) expect(revoked).toContain(id)
    expect(JSON.stringify(feed.body)).not.toContain(desk.username)
    const { keys, gate } = await relayAt()
    await keys.refresh()
    expect(gate.line(lineRequest(line))).toBeNull()
    expect(gate.caller(callerRequest(caller))).toBeNull()
  })

  it('stays small when /v2/keys has outgrown what a relay can read', async () => {
    const many = Array.from({ length: 30_000 }, () => randomUUID())
    const big = await relayPassWorld({
      relay: { nodes, feedCacheMs: 0 },
      seed: (dir) =>
        writeFileSync(
          path.join(dir, 'accounts-v2.json'),
          JSON.stringify({ version: 2, accounts: [], retired: [{ digest: 'a'.repeat(64), at: WORLD_START - 24 * 60 * 60 * 1000, revoked: many }] })
        )
    })
    try {
      const old = await fetch(`${big.origin}/v2/keys`)
      expect(Buffer.byteLength(await old.text())).toBeGreaterThan(KEYS_DOC_MAX_BYTES)
      const feed = await feedOf(big)
      expect(feed.body.revoked).toEqual([])
      expect(feed.bytes).toBeLessThan(4096)
      const desk = await big.account('bigone')
      const pass = await mint(desk.token, 'line', big)
      const { keys, gate } = await relayAt(big)
      expect(await keys.refresh()).toBe(true)
      expect(gate.line(lineRequest(pass))).not.toBeNull()
    } finally {
      await big.close()
    }
  })
})

describe('fail closed: a window too large to publish whole', () => {
  it('withdraws the key (a relay then admits no pass), mints none, and recovers once the window passes', async () => {
    const burst = Array.from({ length: RELAY_FEED_IDS_MAX + 1 }, () => randomUUID())
    const full = await relayPassWorld({
      relay: { nodes, feedCacheMs: 0 },
      seed: (dir) =>
        writeFileSync(path.join(dir, 'accounts-v2.json'), JSON.stringify({ version: 2, accounts: [], retired: [{ digest: 'b'.repeat(64), at: WORLD_START, revoked: burst }] }))
    })
    try {
      const desk = await full.account('fullone')
      const feed = await feedOf(full)
      expect(feed.status).toBe(200)
      expect(feed.body).toMatchObject({ keys: [], complete: false })
      expect(feed.bytes).toBeLessThanOrEqual(RELAY_FEED_BYTES_MAX)
      const refused = await full.post(desk.token, { node: 'fra-1', role: 'line' })
      expect(refused.status).toBe(503)
      expect(refused.body.error).toBe('relay_revocations_full')
      // The relay reads an incomplete feed as no list at all: the ring is withdrawn (refresh says
      // false) and admits nothing, not even a good pass the registry signed.
      const signed = await mintDirect(full, desk)
      const { keys, gate } = await relayAt(full)
      expect(await keys.refresh()).toBe(false)
      expect(keys.status().withdrawn).toBe(true)
      expect(gate.line(lineRequest(signed))).toBeNull()
      // Once the burst is older than the window, the key is back, passes are minted again, and the
      // same relay admits them once it reads a whole feed.
      const later = WORLD_START + RELAY_REVOKED_WINDOW_MS + 1
      expect((await at(full, later, () => feedOf(full))).body).toMatchObject({ complete: true })
      await at(full, later, async () => {
        const again = await full.post(desk.token, { node: 'fra-1', role: 'line' })
        expect(again.status).toBe(201)
        expect(await keys.refresh()).toBe(true)
        expect(keys.status().withdrawn).toBe(false)
        expect(gate.line(lineRequest(again.body.pass as string))).not.toBeNull()
      })
    } finally {
      await full.close()
    }
  })
})

/** A pass's claims as the registry would sign them, built without the route (which is refusing). */
async function mintDirect(w: RelayPassWorld, who: { username: string; deviceId: string; jti: string }): Promise<string> {
  const { relayPassClaims } = await import('../registry/src/v2-relay-pass')
  const account = w.v2.accounts.get(who.username)
  const device = account?.devices.find((d) => d.id === who.deviceId)
  if (!account || !device) throw new Error('no such device')
  const built = relayPassClaims({
    account,
    device,
    claims: { sub: who.username, dev: who.deviceId, scope: 'session', exp: w.clock + 3_600_000, jti: who.jti },
    sitting: who.jti,
    ask: { node: 'fra-1', role: 'line' },
    nodes: new Set(['fra-1']),
    now: w.clock,
    jti: randomUUID(),
    kid: w.v2.tokens.relayKeyId()
  })
  if (!built.ok) throw new Error(built.reason)
  return w.v2.tokens.mintRelayPass(built.claims)
}

describe('no live revocation is trimmed away at the source', () => {
  it('an account past its 200 kept ids keeps every one taken back inside the window, and trims after', async () => {
    const desk = await world.account(name())
    const ended: string[] = []
    for (let i = 0; i < REVOKED_MAX + 25; i += 1) {
      const session = world.v2.accounts.startSession(desk.username, desk.deviceId)
      if (session === null) throw new Error('no session')
      world.v2.accounts.closeSession(desk.username, session.jti)
      ended.push(session.jti)
    }
    const revoked = (await feedOf()).body.revoked as string[]
    for (const id of ended) expect(revoked).toContain(id)
    // Once they are older than the window, the next revocation trims the list to its bound again.
    await at(world, world.clock + RELAY_REVOKED_WINDOW_MS + 1, async () => {
      const one = world.v2.accounts.startSession(desk.username, desk.deviceId)
      if (one === null) throw new Error('no session')
      world.v2.accounts.closeSession(desk.username, one.jti)
      expect(world.v2.accounts.revokedFor(desk.username).length).toBeLessThanOrEqual(REVOKED_MAX)
    })
  })
})

describe('a revocation during the ask is never outrun by the pass', () => {
  it('a session ended while its request body is still arriving mints nothing', async () => {
    const desk = await world.account(name())
    const url = new URL(`${world.origin}${PASS_PATH}`)
    const body = JSON.stringify({ node: 'fra-1', role: 'line' })
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { authorization: `Bearer ${desk.token}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      req.on('error', reject)
      req.flushHeaders()
      setTimeout(() => {
        world.v2.accounts.closeSession(desk.username, desk.jti)
        req.end(body)
      }, 100)
    })
    expect(status).toBe(401)
  })
})

describe('asked before anyone is known: limited by address', () => {
  it('the feed answers a few a minute to one address, then 429, and a relay keeps its last good list', async () => {
    const tight = await relayPassWorld({ relay: { nodes, feedCacheMs: 0, feedPerMinute: 3 } })
    try {
      for (let i = 0; i < 3; i += 1) expect((await feedOf(tight)).status).toBe(200)
      expect((await fetch(`${tight.origin}${RELAY_FEED_PATH}`)).status).toBe(429)
      const later = await at(tight, tight.clock + 60_000, () => feedOf(tight))
      expect(later.status).toBe(200)
    } finally {
      await tight.close()
    }
  })

  it('asks for a pass with no good session are limited by address before any signature is checked', async () => {
    const tight = await relayPassWorld({ relay: { nodes, asksPerAddressPerMinute: 3 } })
    try {
      for (let i = 0; i < 3; i += 1) expect((await tight.post('not.valid', { node: 'fra-1', role: 'line' })).status).toBe(401)
      const desk = await tight.account('tightone')
      const limited = await tight.post(desk.token, { node: 'fra-1', role: 'line' })
      expect(limited.status).toBe(429)
      expect(limited.body.error).toBe('rate_limited')
    } finally {
      await tight.close()
    }
  })

  it('the feed is off, 404, on a registry with no relay nodes', async () => {
    const off = await relayPassWorld()
    try {
      expect((await fetch(`${off.origin}${RELAY_FEED_PATH}`)).status).toBe(404)
    } finally {
      await off.close()
    }
  })
})
