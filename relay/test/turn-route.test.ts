import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { createRelayServer, type RelayAddresses, type RelayServer } from '../src/server'
import { accountTag, createTurnIssuer } from '../src/turn/credentials'
import { isLoopbackAddress, type TurnDesk } from '../src/turn/route'
import type { TurnState, TurnStatus } from '../src/turn/supervisor'
import { DESKTOP, PHONE, makeSigner } from './support/pass-kit'
import { ask } from './support/https'
import { makeTestTls, type TestTls } from './support/tls'
import { testConfig } from './support/relay-config'

/**
 * GET /v1/turn ON THE PUBLIC LISTENER: TURN credentials for a caller the
 * relay already admits (a caller pass in its own header, exactly as on the
 * relay path), never the secret they are made from. A relay run without
 * TURN has no such route; one whose coturn has failed says so with a 503.
 *
 * Credentials are the ACCOUNT's (coturn counts its quota under the account
 * tag, turn-coturn.test.ts), and are handed out at most turn.devicePerMinute
 * to one device and turn.accountPerMinute to one account: past either, 429.
 */

const SECRET = 'route-test-secret-0123456789abcdef'
const CONSOLE = 'https://console.cookrew.dev'
const signer = makeSigner('turn-route-key')
const callerPass = (over: Record<string, unknown> = {}): string => signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone', ...over })
/** Generous enough that the tests sharing a relay never meet a limit. */
const UNLIMITED = { devicePerMinute: 10_000, accountPerMinute: 10_000 }

const statusOf = (state: TurnState): TurnStatus => ({
  state,
  binary: '/usr/bin/turnserver',
  version: '4.6.2',
  pid: 4242,
  restarts: 0,
  lastExit: null,
  nextRestartInMs: null,
  probe: { consecutiveFailures: state === 'failed' ? 5 : 0, lastOkAt: null, lastRttMs: null, lastError: null }
})

/** A desk whose coturn is in whatever state the test sets. */
const deskIn = (state: { current: TurnState }): TurnDesk => {
  const issuer = createTurnIssuer({ secret: SECRET, host: 'localhost', port: 3478, tlsPort: 5349, ttlSeconds: 600 })
  return {
    status: () => statusOf(state.current),
    available: () => state.current !== 'failed' && state.current !== 'stopped',
    issue: (holder) => issuer.issue(holder.account)
  }
}

interface Relay {
  readonly server: RelayServer
  readonly at: RelayAddresses
  readonly tls: TestTls
  readonly state: { current: TurnState }
}

const dirs: string[] = []
const servers: RelayServer[] = []

async function relayWith(
  turn: 'none' | 'desk',
  over: { localCredentials?: boolean; devicePerMinute?: number; accountPerMinute?: number } = {}
): Promise<Relay> {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-turn-route-'))
  dirs.push(dir)
  const tls = makeTestTls(dir)
  const state = { current: 'running' as TurnState }
  const config = testConfig(dir, tls, [signer.jwk], {
    consoleOrigin: CONSOLE,
    turn: {
      enabled: true,
      listenIp: '127.0.0.1',
      publicIp: '203.0.113.7',
      localCredentials: over.localCredentials ?? false,
      devicePerMinute: over.devicePerMinute ?? UNLIMITED.devicePerMinute,
      accountPerMinute: over.accountPerMinute ?? UNLIMITED.accountPerMinute
    }
  })
  const server = createRelayServer({ config, version: 'turn-test', turn: turn === 'desk' ? deskIn(state) : null })
  servers.push(server)
  return { server, at: await server.start(), tls, state }
}

const get = (relay: Relay, headers: Record<string, string> = {}, method = 'GET') =>
  ask('https', relay.at.https.port, '/v1/turn', { ca: relay.tls.ca, headers, method })

let withTurn: Relay
let withoutTurn: Relay
let local: Relay
let limited: Relay

beforeAll(async () => {
  ;[withTurn, withoutTurn, local, limited] = await Promise.all([
    relayWith('desk'),
    relayWith('none'),
    relayWith('desk', { localCredentials: true }),
    relayWith('desk', { devicePerMinute: 2, accountPerMinute: 3 })
  ])
})

afterAll(async () => {
  await Promise.all(servers.map((server) => server.stop()))
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('GET /v1/turn', () => {
  it('is not there on a relay run without TURN', async () => {
    const answer = await get(withoutTurn, { [RELAY_SESSION_HEADER]: callerPass() })
    expect(answer.status).toBe(404)
    expect(JSON.parse(answer.body)).toMatchObject({ error: 'not_found' })
  })

  it('asks for a caller pass, as the relay path does', async () => {
    const bare = await get(withTurn)
    expect(bare.status).toBe(401)
    expect(JSON.parse(bare.body)).toEqual({ error: 'unauthenticated', message: 'Sign in to see this.' })
    expect((await get(withTurn, { [RELAY_SESSION_HEADER]: signer.mint({ role: 'line' }) })).status).toBe(401)
    expect((await get(withTurn, { [RELAY_SESSION_HEADER]: 'not.a-pass' })).status).toBe(401)
    expect((await get(withTurn, { authorization: `Bearer ${callerPass()}` })).status).toBe(401)
  })

  it('answers a caller with credentials for its own account, never kept by anyone', async () => {
    const answer = await get(withTurn, { [RELAY_SESSION_HEADER]: callerPass() })
    expect(answer.status).toBe(200)
    expect(answer.headers['cache-control']).toBe('private, no-store')
    const body = JSON.parse(answer.body) as { iceServers: { urls: string[] }[]; username: string; credential: string; ttlSeconds: number }
    expect(body.iceServers[0].urls).toEqual(['stun:localhost:3478', 'turn:localhost:3478?transport=udp', 'turns:localhost:5349?transport=tcp'])
    expect(body.username).toMatch(new RegExp(`^\\d+:${accountTag(SECRET, 'owner')}$`))
    expect(body.ttlSeconds).toBe(600)
    expect(answer.body).not.toContain(SECRET)
  })

  it('hands every device of one account the same tag, so another device is not another quota', async () => {
    const tagOf = async (pass: string): Promise<string> =>
      (JSON.parse((await get(withTurn, { [RELAY_SESSION_HEADER]: pass })).body) as { username: string }).username.split(':')[1]
    const phone = await tagOf(callerPass())
    const desktop = await tagOf(callerPass({ dev: DESKTOP, dn: 'This Mac' }))
    const stranger = await tagOf(callerPass({ sub: 'stranger' }))
    expect(desktop).toBe(phone)
    expect(stranger).not.toBe(phone)
  })

  it('says 503 turn_unavailable while coturn is failed, and answers again once it is back', async () => {
    withTurn.state.current = 'failed'
    try {
      const answer = await get(withTurn, { [RELAY_SESSION_HEADER]: callerPass() })
      expect(answer.status).toBe(503)
      expect(JSON.parse(answer.body)).toMatchObject({ error: 'turn_unavailable' })
      expect(answer.headers['retry-after']).toBe('30')
    } finally {
      withTurn.state.current = 'running'
    }
    expect((await get(withTurn, { [RELAY_SESSION_HEADER]: callerPass() })).status).toBe(200)
  })

  it('answers the console’s page, preflight and all, and refuses any other page', async () => {
    const preflight = await get(withTurn, { origin: CONSOLE, 'access-control-request-headers': RELAY_SESSION_HEADER }, 'OPTIONS')
    expect(preflight.status).toBe(204)
    expect(preflight.headers['access-control-allow-origin']).toBe(CONSOLE)
    expect(preflight.headers['access-control-allow-headers']).toContain(RELAY_SESSION_HEADER)
    const page = await get(withTurn, { origin: CONSOLE, [RELAY_SESSION_HEADER]: callerPass() })
    expect(page.status).toBe(200)
    expect(page.headers['access-control-allow-origin']).toBe(CONSOLE)
    const other = await get(withTurn, { origin: 'https://evil.example', [RELAY_SESSION_HEADER]: callerPass() })
    expect(other.status).toBe(403)
    expect((await get(withTurn, { origin: 'https://evil.example' }, 'OPTIONS')).status).toBe(403)
  })

  it('takes GET only', async () => {
    expect((await get(withTurn, { [RELAY_SESSION_HEADER]: callerPass() }, 'POST')).status).toBe(405)
  })
})

describe('how often /v1/turn answers', () => {
  const statusOfAsk = async (over: Record<string, unknown>): Promise<{ status: number; retryAfter: unknown; body: unknown }> => {
    const answer = await get(limited, { [RELAY_SESSION_HEADER]: callerPass(over) })
    return { status: answer.status, retryAfter: answer.headers['retry-after'], body: JSON.parse(answer.body) }
  }

  it('is turn.devicePerMinute for one device, then 429 with how long to wait — and the account’s other device still gets its turn', async () => {
    const account = { sub: 'rate-device' }
    expect((await statusOfAsk(account)).status).toBe(200)
    expect((await statusOfAsk(account)).status).toBe(200)
    const third = await statusOfAsk(account)
    expect(third.status).toBe(429)
    expect(third.body).toMatchObject({ error: 'too_many_requests' })
    expect(Number(third.retryAfter)).toBeGreaterThanOrEqual(1)
    expect(Number(third.retryAfter)).toBeLessThanOrEqual(30)
    // Another device of the same account: its own bucket, and the account's third.
    expect((await statusOfAsk({ ...account, dev: DESKTOP, dn: 'This Mac' })).status).toBe(200)
  })

  it('is turn.accountPerMinute for one account across all its devices', async () => {
    const account = { sub: 'rate-account' }
    const third = '22222222-3333-4444-8555-666666666666'
    expect((await statusOfAsk(account)).status).toBe(200)
    expect((await statusOfAsk(account)).status).toBe(200)
    expect((await statusOfAsk({ ...account, dev: DESKTOP, dn: 'This Mac' })).status).toBe(200)
    // Three spent between two devices: a device with nothing spent is refused for its account.
    const fresh = await statusOfAsk({ ...account, dev: third, mach: [DESKTOP, PHONE, third] })
    expect(fresh.status).toBe(429)
    expect(fresh.body).toMatchObject({ error: 'too_many_requests' })
    // Somebody else's account is not held to it.
    expect((await statusOfAsk({ sub: 'rate-neighbour' })).status).toBe(200)
  })

  it('is counted only for passes that verify', async () => {
    expect((await get(limited, { [RELAY_SESSION_HEADER]: 'not.a-pass' })).status).toBe(401)
    expect((await statusOfAsk({ sub: 'fresh-account' })).status).toBe(200)
  })
})

describe('turn.localCredentials', () => {
  it('lets a loopback request without a pass have credentials, for testing on one machine', async () => {
    const answer = await get(local)
    expect(answer.status).toBe(200)
    expect((JSON.parse(answer.body) as { username: string }).username).toMatch(new RegExp(`:${accountTag(SECRET, 'local')}$`))
  })

  it('still refuses a pass that does not verify', async () => {
    expect((await get(local, { [RELAY_SESSION_HEADER]: 'not.a-pass' })).status).toBe(401)
  })

  it('is loopback only: an address off this machine is not', () => {
    expect(['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1'].map(isLoopbackAddress)).toEqual([true, true, true, true])
    expect(['10.0.0.1', '::ffff:10.0.0.1', '203.0.113.7', '', undefined].map(isLoopbackAddress)).toEqual([false, false, false, false, false])
  })
})

describe('TURN on loopback health and metrics', () => {
  it('reports coturn’s state, and the relay stays healthy while it is failed', async () => {
    withTurn.state.current = 'failed'
    try {
      const health = JSON.parse((await ask('http', withTurn.at.health.port, '/health')).body) as Record<string, unknown>
      expect(health).toEqual({ ok: true, version: 'turn-test', turn: 'failed' })
      const metrics = JSON.parse((await ask('http', withTurn.at.health.port, '/metrics')).body) as { turn: TurnStatus }
      expect(metrics.turn).toMatchObject({ state: 'failed', version: '4.6.2', probe: { consecutiveFailures: 5 } })
    } finally {
      withTurn.state.current = 'running'
    }
  })

  it('says off for a relay run without TURN', async () => {
    const health = JSON.parse((await ask('http', withoutTurn.at.health.port, '/health')).body) as Record<string, unknown>
    expect(health.turn).toBe('off')
    const metrics = JSON.parse((await ask('http', withoutTurn.at.health.port, '/metrics')).body) as { turn: unknown }
    expect(metrics.turn).toEqual({ state: 'off' })
  })
})
