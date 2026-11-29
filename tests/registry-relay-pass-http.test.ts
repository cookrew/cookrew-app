import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { RELAY_PASS_TTL_MS } from '../registry/src/v2-relay-pass'
import { CONSOLE_SESSION_TTL_MS } from '../registry/src/v2-tokens'
import { createKeyRing } from '../relay/src/keys'
import { createPassGate } from '../relay/src/gate-pass'
import { verifyPass } from '../relay/src/pass'
import { callerRequest, claimsOf, lineRequest, PASS_PATH, relayPassWorld, reshaped, type RelayPassWorld } from './registry-relay-pass-world'

/**
 * POST /v2/me/relay-pass, OVER HTTP, AND THE PASS AT A RELAY.
 *
 * Every pass here is checked the way a standalone relay checks it: a key ring
 * that fetched this registry's own /v2/keys, and the relay's pass gate
 * (relay/src/gate-pass.ts), neither of them changed by this lane.
 */

const PER_MINUTE = 4
/** A node whose host is not <id>.relay.cookrew.dev: its origin comes from the operator's list. */
const HKG_ORIGIN = 'https://relay-hkg.cookrew.dev'
let world: RelayPassWorld
let n = 0
const name = (): string => `relayed${++n}`

beforeAll(async () => {
  world = await relayPassWorld({ relay: { nodes: ['fra-1', 'tyo-1', `hkg=${HKG_ORIGIN}`], passesPerMinute: PER_MINUTE } })
})
afterAll(async () => world.close())

/** The relay's own key ring and gate, pointed at this registry. */
const relayAt = async (nodeId: string) => {
  const keys = createKeyRing({ pinned: [], keysUrl: `${world.origin}/v2/keys`, pollMs: 3_600_000, now: () => world.clock })
  expect(await keys.refresh()).toBe(true)
  const gate = createPassGate({ keys, nodeId, consoleOrigin: null, now: () => world.clock })
  return { keys, gate }
}

const mint = async (token: string, node: string, role: 'line' | 'caller') => {
  const out = await world.post(token, { node, role })
  expect(out.status, JSON.stringify(out.body)).toBe(201)
  return out.body as { pass: string; exp: number; node: string; role: string; origin: string | null }
}

describe('a machine’s line pass and a device’s caller pass, verified by the relay', () => {
  it('a desktop gets a line pass the relay admits for its own line, at the node it named', async () => {
    const desk = await world.account(name())
    const out = await mint(desk.token, 'fra-1', 'line')
    expect(out).toMatchObject({ node: 'fra-1', role: 'line', exp: world.clock + RELAY_PASS_TTL_MS })
    expect(Object.keys(out).sort()).toEqual(['exp', 'node', 'origin', 'pass', 'role'])
    // A node listed by id alone has no configured origin, and the registry invents none.
    expect(out.origin).toBeNull()
    const fra = await relayAt('fra-1')
    expect(fra.gate.line(lineRequest(out.pass))).toEqual({
      account: desk.username,
      tokenDevice: desk.deviceId,
      device: { id: desk.deviceId, name: 'Solis' },
      machines: [desk.deviceId]
    })
    // One relay's pass opens no other, and a line pass is not a caller's.
    const tyo = await relayAt('tyo-1')
    expect(tyo.gate.line(lineRequest(out.pass))).toBeNull()
    expect(fra.gate.caller(callerRequest(out.pass))).toBeNull()
    expect(claimsOf(out.pass).sid).toBe(desk.jti)
  })

  it('a phone gets a caller pass naming every machine of its account, and no line pass', async () => {
    const desk = await world.account(name())
    const second = world.device(desk.username, 'desktop')
    const phone = world.device(desk.username, 'phone')
    const out = await mint(phone.token, 'tyo-1', 'caller')
    const { gate } = await relayAt('tyo-1')
    const caller = gate.caller(callerRequest(out.pass))
    expect(caller?.account).toBe(desk.username)
    expect(caller?.tokenDevice).toBe(phone.deviceId)
    expect([...(caller?.machines ?? [])].sort()).toEqual([desk.deviceId, second.deviceId].sort())
    expect(caller?.machines).not.toContain(phone.deviceId)
    const line = await world.post(phone.token, { node: 'tyo-1', role: 'line' })
    expect(line.status).toBe(403)
    expect(line.body.error).toBe('not_machine')
  })

  it('answers private and unstored: a pass is a bearer credential', async () => {
    const desk = await world.account(name())
    const response = await fetch(`${world.origin}${PASS_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${desk.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ node: 'fra-1', role: 'line' })
    })
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })
})

describe('who may ask: a signed-in session as a Bearer, and nothing else', () => {
  it('no token, a garbage token, or a session cookie alone: 401', async () => {
    const desk = await world.account(name())
    expect((await world.post(null, { node: 'fra-1', role: 'line' })).status).toBe(401)
    expect((await world.post('not.a-token', { node: 'fra-1', role: 'line' })).status).toBe(401)
    const cookie = await world.post(null, { node: 'fra-1', role: 'line' }, { cookie: `__Host-cr_session=${desk.token}` })
    expect(cookie.status).toBe(401)
  })

  it('no other registry token buys a pass: call, canvas, grant, or a relay pass itself', async () => {
    const desk = await world.account(name())
    const { tokens } = world.v2
    const others = [
      tokens.mintCallToken(desk.username, desk.deviceId, `@${desk.username}/alpha`).token,
      tokens.mintCanvasToken(desk.username, desk.deviceId, desk.deviceId).token,
      tokens.mintMachineGrant(desk.username, desk.deviceId, 'a'.repeat(43), desk.jti).token,
      (await mint(desk.token, 'fra-1', 'line')).pass
    ]
    for (const token of others) expect((await world.post(token, { node: 'fra-1', role: 'caller' })).status).toBe(401)
    // And a pass is no session anywhere on the registry.
    const pass = others[others.length - 1]
    const me = await fetch(`${world.origin}/v2/me`, { headers: { authorization: `Bearer ${pass}` } })
    expect(me.status).toBe(401)
  })

  it('a phone joined and not kept yet gets no pass, as it gets no relay', async () => {
    const desk = await world.account(name())
    const pending = world.device(desk.username, 'phone', { pendingBy: desk.deviceId })
    expect((await world.post(pending.token, { node: 'fra-1', role: 'caller' })).status).toBe(401)
  })

  it('a signed-out sitting, a revoked device and a deleted account mint nothing', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const watch = world.device(desk.username, 'watch')
    await fetch(`${world.origin}/v2/sessions/current`, { method: 'DELETE', headers: { authorization: `Bearer ${phone.token}` } })
    expect((await world.post(phone.token, { node: 'fra-1', role: 'caller' })).status).toBe(401)
    expect(world.v2.accounts.revokeDevice(desk.username, watch.deviceId).ok).toBe(true)
    expect((await world.post(watch.token, { node: 'fra-1', role: 'caller' })).status).toBe(401)
    expect(world.v2.accounts.close(desk.username)).toBe(true)
    expect((await world.post(desk.token, { node: 'fra-1', role: 'line' })).status).toBe(401)
  })
})

describe('where the node is: the operator’s configured origin, never the asker’s', () => {
  it('a node listed as id=origin answers that origin, for a line and a caller alike', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const line = await mint(desk.token, 'hkg', 'line')
    const caller = await mint(phone.token, 'hkg', 'caller')
    expect(line).toMatchObject({ node: 'hkg', role: 'line', origin: HKG_ORIGIN })
    expect(caller).toMatchObject({ node: 'hkg', role: 'caller', origin: HKG_ORIGIN })
    // The pass itself is unchanged: its audience is the node id, which the relay checks.
    expect(claimsOf(line.pass).aud).toBe('relay:hkg')
    expect(claimsOf(line.pass)).not.toHaveProperty('origin')
    expect((await relayAt('hkg')).gate.line(lineRequest(line.pass))?.tokenDevice).toBe(desk.deviceId)
  })

  it('an origin, host or address in the body changes nothing the registry answers', async () => {
    const desk = await world.account(name())
    const steer = { origin: 'https://evil.example', host: 'evil.example', url: 'https://evil.example/v2/canvas', relay: 'https://evil.example' }
    const named = await world.post(desk.token, { node: 'hkg', role: 'line', ...steer })
    expect(named.status).toBe(201)
    expect(named.body.origin).toBe(HKG_ORIGIN)
    const bare = await world.post(desk.token, { node: 'fra-1', role: 'line', ...steer })
    expect(bare.status).toBe(201)
    expect(bare.body.origin).toBeNull()
    expect(JSON.stringify([named.body, bare.body])).not.toContain('evil.example')
  })
})

describe('what may be asked: an allow-listed node and one of two roles', () => {
  it('a node off the list is refused, by name or by address; no destination is taken from the asker', async () => {
    const desk = await world.account(name())
    for (const node of ['ams-1', 'relay:fra-1', 'https://evil.example', '127.0.0.1', '']) {
      // A machine per ask: a refused ask is counted against the limit like any other.
      const machine = world.device(desk.username, 'desktop')
      const out = await world.post(machine.token, { node, role: 'line' })
      expect(out.status, node).toBe(404)
      expect(out.body.error).toBe('unknown_relay')
    }
  })

  it('a malformed body, an unknown role, an oversized body: 400 or 413, and no pass', async () => {
    const desk = await world.account(name())
    expect((await world.post(desk.token, '{not json')).status).toBe(400)
    expect((await world.post(desk.token, { node: 'fra-1', role: 'owner' })).status).toBe(400)
    expect((await world.post(desk.token, { node: 'fra-1' })).status).toBe(400)
    const big = await world.post(desk.token, { node: 'fra-1', role: 'line', pad: 'x'.repeat(8 * 1024) })
    expect(big.status).toBe(413)
  })

  it('a pass names the asking session’s own account, whatever the body says', async () => {
    const alice = await world.account(name())
    const bob = await world.account(name())
    const out = await world.post(alice.token, { node: 'fra-1', role: 'line', sub: bob.username, dev: bob.deviceId, mach: [bob.deviceId] })
    expect(out.status).toBe(201)
    const claims = claimsOf(out.body.pass as string)
    expect(claims).toMatchObject({ sub: alice.username, dev: alice.deviceId, mach: [alice.deviceId] })
  })

  it('only POST: the path answers 404 to any other method', async () => {
    const desk = await world.account(name())
    const got = await fetch(`${world.origin}${PASS_PATH}`, { headers: { authorization: `Bearer ${desk.token}` } })
    expect(got.status).toBe(404)
  })

  it('a write from another page’s origin is refused before anything is minted', async () => {
    const desk = await world.account(name())
    const out = await world.post(desk.token, { node: 'fra-1', role: 'line' }, { origin: 'https://evil.example' })
    expect(out.status).toBe(403)
  })
})

describe('cross-account: one account’s pass reaches none of another’s machines', () => {
  it('at the relay, the caller’s machines are its own, and its line is named for its own account', async () => {
    const alice = await world.account(name())
    const bob = await world.account(name())
    const alicePhone = world.device(alice.username, 'phone')
    const caller = (await relayAt('fra-1')).gate.caller(callerRequest((await mint(alicePhone.token, 'fra-1', 'caller')).pass))
    expect(caller?.machines).toEqual([alice.deviceId])
    expect(caller?.machines).not.toContain(bob.deviceId)
  })

  it('a pass reshaped to name another account’s machine, or another account, is refused at the relay', async () => {
    const alice = await world.account(name())
    const bob = await world.account(name())
    const pass = (await mint(alice.token, 'fra-1', 'line')).pass
    const { gate, keys } = await relayAt('fra-1')
    const intoBob = reshaped(pass, (c) => ({ ...c, mach: [...(c.mach as string[]), bob.deviceId] }))
    const asBob = reshaped(pass, (c) => ({ ...c, sub: bob.username, dev: bob.deviceId, mach: [bob.deviceId] }))
    for (const forged of [intoBob, asBob]) {
      expect(gate.line(lineRequest(forged))).toBeNull()
      expect(verifyPass(forged, { audience: 'relay:fra-1', role: 'line', now: world.clock }, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    }
  })
})

describe('the console: a caller pass inside its short session, and never a line', () => {
  it('is allowed this one route, mints a caller pass no longer-lived than its own token', async () => {
    const desk = await world.account(name())
    const page = world.device(desk.username, 'browser', { console: true })
    const out = await mint(page.token, 'fra-1', 'caller')
    expect(out.exp).toBeLessThanOrEqual(world.clock + Math.min(RELAY_PASS_TTL_MS, CONSOLE_SESSION_TTL_MS))
    expect((await relayAt('fra-1')).gate.caller(callerRequest(out.pass))?.machines).toEqual([desk.deviceId])
  })

  it('a console session asking for a line is refused, even on a machine', async () => {
    const desk = await world.account(name())
    const consoleOnDesk = world.device(desk.username, 'desktop', { console: true })
    const out = await world.post(consoleOnDesk.token, { node: 'fra-1', role: 'line' })
    expect(out.status).toBe(403)
    expect(out.body.error).toBe('console_scope')
  })
})

describe('expiry: inside the session’s own, and at the relay to the millisecond', () => {
  it('a session token that ends sooner than ten minutes bounds the pass to it', async () => {
    const desk = await world.account(name())
    const short = world.device(desk.username, 'phone', { expAt: world.clock + 45_000 })
    const out = await mint(short.token, 'fra-1', 'caller')
    expect(out.exp).toBe(world.clock + 45_000)
    expect(claimsOf(out.pass)).toMatchObject({ iat: world.clock, exp: world.clock + 45_000 })
  })

  it('a pass the relay admits now is refused once its life and the relay’s skew have passed', async () => {
    const desk = await world.account(name())
    const out = await mint(desk.token, 'fra-1', 'line')
    const { gate, keys } = await relayAt('fra-1')
    const start = world.clock
    try {
      world.clock = out.exp + 60_000
      // The relay refuses every pass on a revocation list older than its maxStaleSeconds: it polls, so poll.
      expect(await keys.refresh()).toBe(true)
      expect(gate.line(lineRequest(out.pass))).not.toBeNull()
      world.clock = out.exp + 60_001
      expect(gate.line(lineRequest(out.pass))).toBeNull()
    } finally {
      world.clock = start
    }
  })
})

describe('revocation reaches the relay by the list /v2/keys already publishes', () => {
  it('signing out ends the sitting’s passes at the relay on its next poll', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const pass = (await mint(phone.token, 'fra-1', 'caller')).pass
    const { gate, keys } = await relayAt('fra-1')
    expect(gate.caller(callerRequest(pass))).not.toBeNull()
    await fetch(`${world.origin}/v2/sessions/current`, { method: 'DELETE', headers: { authorization: `Bearer ${phone.token}` } })
    expect(await keys.refresh()).toBe(true)
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'caller', now: world.clock }, keys)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('a revoked device’s passes end at the relay', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const pass = (await mint(phone.token, 'fra-1', 'caller')).pass
    const { keys } = await relayAt('fra-1')
    expect(world.v2.accounts.revokeDevice(desk.username, phone.deviceId).ok).toBe(true)
    await keys.refresh()
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'caller', now: world.clock }, keys)).toEqual({ ok: false, reason: 'revoked' })
  })

  it('a deleted account’s passes end by its revoked device ids; no name or digest is published for it', async () => {
    const desk = await world.account(name())
    const pass = (await mint(desk.token, 'fra-1', 'line')).pass
    const { gate, keys } = await relayAt('fra-1')
    expect(world.v2.accounts.close(desk.username)).toBe(true)
    await keys.refresh()
    expect(gate.line(lineRequest(pass))).toBeNull()
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'line', now: world.clock }, keys)).toEqual({ ok: false, reason: 'revoked' })
    const doc = (await (await fetch(`${world.origin}/v2/keys`)).json()) as Record<string, unknown>
    expect(Object.keys(doc).sort()).toEqual(['jwk', 'revoked'])
    expect(JSON.stringify(doc)).not.toContain(desk.username)
  })
})

describe('rate limits: a few passes a minute per device', () => {
  it('past the limit a device is refused 429 for the rest of the window; another device is not', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    for (let i = 0; i < PER_MINUTE; i += 1) expect((await world.post(desk.token, { node: 'fra-1', role: 'line' })).status).toBe(201)
    const limited = await world.post(desk.token, { node: 'fra-1', role: 'line' })
    expect(limited.status).toBe(429)
    expect(limited.body.error).toBe('rate_limited')
    expect((await world.post(phone.token, { node: 'fra-1', role: 'caller' })).status).toBe(201)
    const start = world.clock
    try {
      world.clock = start + 60_000
      expect((await world.post(desk.token, { node: 'fra-1', role: 'line' })).status).toBe(201)
    } finally {
      world.clock = start
    }
  })
})

describe('off: a registry with no relay nodes has no such route', () => {
  it('answers 404 not_found, and /v2/me is untouched', async () => {
    const off = await relayPassWorld()
    try {
      const desk = await off.account(`off${randomUUID().slice(0, 8)}`)
      const out = await off.post(desk.token, { node: 'fra-1', role: 'line' })
      expect(out.status).toBe(404)
      expect(out.body.error).toBe('not_found')
      const me = await fetch(`${off.origin}/v2/me`, { headers: { authorization: `Bearer ${desk.token}` } })
      expect(me.status).toBe(200)
    } finally {
      await off.close()
    }
  })
})
