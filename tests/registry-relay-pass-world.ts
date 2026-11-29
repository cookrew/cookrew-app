import { mkdtempSync, rmSync } from 'node:fs'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { IncomingMessage, Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, type V2Options } from '../registry/src/v2-routes'
import type { V2Identity } from '../registry/src/v2-http'
import type { DeviceKind } from '../registry/src/v2-accounts'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'

/**
 * A REAL REGISTRY THAT MINTS RELAY PASSES, for tests/registry-relay-pass*.
 *
 * Accounts and sessions are made in-process (the sign-in ladder has its own
 * suites); what is real is everything a pass touches: the router, the console
 * allow-list, the token key, /v2/keys and the revoked list it publishes. The
 * clock is the test's, so a pass's bounds can be read to the millisecond.
 */

export const PASSWORD = 'correct horse battery staple'
export const PASS_PATH = '/v2/me/relay-pass'

export interface Signed {
  readonly username: string
  readonly deviceId: string
  readonly token: string
  readonly jti: string
}

export interface RelayPassWorld {
  readonly origin: string
  readonly v2: V2Identity
  clock: number
  /** An account, and its first machine signed in. */
  account(username: string): Promise<Signed>
  /** Another device of the account, signed in. `console`: a console page's session. */
  device(username: string, kind: DeviceKind, options?: { console?: boolean; expAt?: number; pendingBy?: string }): Signed
  post(token: string | null, body: unknown, headers?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>
  close(): Promise<void>
}

const ed25519Jwk = (): Record<string, string> => {
  const jwk = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as Record<string, string>
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x }
}

export const WORLD_START = Date.parse('2026-11-28T09:00:00Z')

export async function relayPassWorld(
  options: { relay?: V2Options['relay']; consoleOrigin?: string; seed?: (dir: string) => void } = {}
): Promise<RelayPassWorld> {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-pass-world-'))
  // Files written before the registry reads them: a store as an older process left it.
  options.seed?.(dir)
  const state = { clock: WORLD_START }
  const now = (): number => state.clock
  const v2 = createV2(dir, {
    now,
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 },
    ...(options.relay === undefined ? {} : { relay: options.relay }),
    ...(options.consoleOrigin === undefined ? {} : { consoleOrigin: options.consoleOrigin })
  })
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const signIn = (username: string, deviceId: string, extra: { console?: boolean; expAt?: number } = {}): Signed => {
    const session = v2.accounts.startSession(username, deviceId, { verifiedBy: 'passkey', ...(extra.console ? { via: 'console' as const } : {}) })
    if (session === null) throw new Error('no session')
    const minted = v2.tokens.mintSession(username, deviceId, session.jti, extra.expAt, extra.console ? 'console' : undefined)
    return { username, deviceId, token: minted.token, jti: session.jti }
  }

  return {
    origin,
    v2,
    get clock() {
      return state.clock
    },
    set clock(value: number) {
      state.clock = value
    },
    account: async (username) => {
      const device = { id: randomUUID(), kind: 'desktop', name: 'Solis', jwk: ed25519Jwk() }
      const made = await v2.accounts.create({ username, password: PASSWORD, device })
      if (!made.ok) throw new Error(`could not make ${username}: ${made.reason}`)
      return signIn(username, device.id)
    },
    device: (username, kind, extra = {}) => {
      const id = randomUUID()
      const input = { id, kind: kind === 'watch' ? 'watch' : kind, name: `${kind} of ${username}`, jwk: ed25519Jwk() }
      const attached = v2.accounts.attachDevice(username, input, {
        ...(kind === 'watch' ? { watch: true } : {}),
        ...(extra.pendingBy === undefined ? {} : { phoneKeptBy: extra.pendingBy })
      })
      if (!attached.ok) throw new Error(attached.reason)
      return signIn(username, id, extra)
    },
    post: async (token, body, headers = {}) => {
      const response = await fetch(`${origin}${PASS_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      })
      const text = await response.text()
      let parsed: Record<string, unknown> = {}
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {}
      } catch {
        parsed = { raw: text }
      }
      return { status: response.status, body: parsed }
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          rmSync(dir, { recursive: true, force: true })
          resolve()
        })
      })
  }
}

/** A request as the relay's gate reads it: only the headers matter. */
export const lineRequest = (pass: string): IncomingMessage => ({ headers: { authorization: `Bearer ${pass}` } }) as unknown as IncomingMessage
export const callerRequest = (pass: string): IncomingMessage => ({ headers: { [RELAY_SESSION_HEADER]: pass } }) as unknown as IncomingMessage

/** A pass's claims, read without checking anything: for the tests' own assertions. */
export const claimsOf = (pass: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(pass.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>

/** The same signature over claims somebody changed. */
export const reshaped = (pass: string, change: (claims: Record<string, unknown>) => Record<string, unknown>): string => {
  const [, signature] = pass.split('.')
  const body = Buffer.from(JSON.stringify(change(claimsOf(pass))), 'utf8').toString('base64url')
  return `${body}.${signature}`
}
