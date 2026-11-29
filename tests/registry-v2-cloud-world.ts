import { expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, type V2Identity, type V2Options } from '../registry/src/v2-routes'
import { V2Accounts } from '../registry/src/v2-accounts'
import { MODELS_ORIGIN, OFFICIAL_MODELS, OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_LIFETIME_MS } from '../src/shared/cloud'

/**
 * COOKREW CLOUD, A WORLD TO TEST IT IN: a real in-process registry on a
 * clock the test moves, the official provider's account and provisioned
 * machines, and the helpers every cloud suite shares.
 *
 * A PROVIDER'S NAME IS RESERVED on a registry that names it (v2-accounts.ts),
 * so its account is made before the registry starts, by a store that reserves
 * nothing — as `cookrew-cloud` already exists in production. Its machines are
 * provisioned by id (--provider-devices), so their ids are made here first.
 */

export const PASSWORD = 'correct horse battery staple'
export const ACME = 'acme-cloud'

type Kind = 'desktop' | 'phone' | 'browser' | 'watch'
export const device = (kind: Kind = 'desktop', name = 'Mac mini') => ({
  id: randomUUID(),
  kind,
  name,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') }
})
export type TestDevice = ReturnType<typeof device>

export interface Signed {
  username: string
  token: string
  deviceId: string
}

/** The provisioned machines: the official one, a second official one, and another provider's. */
export interface Machines {
  readonly official: TestDevice
  readonly spare: TestDevice
  readonly acme: TestDevice
}

export interface CloudWorld {
  origin: string
  dir: string
  v2: V2Identity
  clock: { now: number }
  machines: Machines
  call: (method: string, p: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>
  /** A new account whose first desktop proved the password: a trusted machine. */
  host: (prefix?: string) => Promise<Signed>
  /** The official provider's provisioned, proved machine. */
  provider: () => Promise<Signed>
  /** The official account's second provisioned machine, joined by code and proved. */
  spare: () => Promise<Signed>
  /** Another provider account's provisioned machine. */
  acme: () => Promise<Signed>
  sandboxOf: (owner: Signed) => Promise<Signed>
  joined: (owner: Signed, code: string, joining?: TestDevice) => Promise<Signed>
  codeFor: (token: string, body: Record<string, unknown>) => Promise<string>
  /** The provider offers sandboxes (and the official models, unless told not to). */
  offer: (provider: Signed, body?: Record<string, unknown>) => Promise<Response>
  /** A second registry over the same data directory: what a restart reads back. */
  reload: () => V2Identity
  close: () => Promise<void>
}

export const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
export const bodyOf = async <T>(res: Response): Promise<T> => (await res.json()) as T
export const errorOf = async (res: Response): Promise<string> => (await bodyOf<{ error: string }>(res)).error

export const fullOffer = (capacity = 4): Record<string, unknown> => ({
  sandboxes: { capacity, lifetimeMs: SANDBOX_LIFETIME_MS },
  models: { origin: MODELS_ORIGIN, models: [...OFFICIAL_MODELS] }
})

export interface WorldOptions {
  cloud?: V2Options['cloud']
  limits?: Partial<NonNullable<V2Options['limits']>>
  v2?: Partial<V2Options>
  /** Provider accounts made before the registry starts. Default: the official one and ACME. */
  precreate?: readonly string[]
}

/** The data directory, the provisioned machines and the v2 options a cloud registry boots with. */
export async function cloudData(options: WorldOptions = {}): Promise<{ dir: string; clock: { now: number }; machines: Machines; v2Options: V2Options }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-cloud-'))
  const clock = { now: Date.now() }
  const machines: Machines = { official: device('desktop', 'Solis-Core'), spare: device('desktop', 'Solis-Spare'), acme: device('desktop', 'Acme Box') }
  const setup = new V2Accounts(dir, () => clock.now)
  for (const name of options.precreate ?? [OFFICIAL_PROVIDER_ACCOUNT, ACME]) {
    const out = await setup.create({ username: name, password: PASSWORD, device: name === ACME ? machines.acme : machines.official })
    expect(out.ok, name).toBe(true)
  }
  const v2Options: V2Options = {
    ...options.v2,
    secondStep: 'legacy',
    now: () => clock.now,
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000, joinPerMinute: 1000, joinCodesPerHour: 1000, sandboxCodesPerHour: 1000, ...options.limits },
    // No interval unless a suite asks for one: the clock is the test's, and so is the sweep.
    cloud: {
      sweepEveryMs: 0,
      providerDevices: { [OFFICIAL_PROVIDER_ACCOUNT]: [machines.official.id, machines.spare.id], [ACME]: [machines.acme.id] },
      ...options.cloud
    }
  }
  return { dir, clock, machines, v2Options }
}

/** A session for a machine that exists already, proved: what a provider's own sign-in leaves. */
export function provedSession(v2: V2Identity, username: string, deviceId: string): Signed {
  v2.accounts.trustMachine(username, deviceId)
  const session = v2.accounts.startSession(username, deviceId, { verifiedBy: 'password' })
  if (session === null) throw new Error(`no session for ${username}`)
  return { username, token: v2.tokens.mintSession(username, deviceId, session.jti).token, deviceId }
}

export async function cloudWorld(options: WorldOptions = {}): Promise<CloudWorld> {
  const { dir, clock, machines, v2Options } = await cloudData(options)
  const v2 = createV2(dir, v2Options)
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${origin}${p}`, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual'
    })

  let made = 0
  const host = async (prefix = 'cu'): Promise<Signed> => {
    const username = `${prefix}${++made}${randomBytes(2).toString('hex')}`
    const desk = device()
    const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: desk })
    expect(res.status, username).toBe(201)
    const out = await bodyOf<{ session: { token: string } }>(res)
    return { username, token: out.session.token, deviceId: desk.id }
  }
  const codeFor = async (token: string, body: Record<string, unknown>): Promise<string> => {
    const res = await call('POST', '/v2/me/join-codes', body, bearer(token))
    expect(res.status).toBe(201)
    return (await bodyOf<{ code: string }>(res)).code
  }
  const joined = async (owner: Signed, code: string, joining = device('desktop', 'Sandbox')): Promise<Signed> => {
    const res = await call('POST', '/v2/join', { code, device: joining })
    expect(res.status).toBe(201)
    const out = await bodyOf<{ token: string; username: string }>(res)
    return { username: out.username ?? owner.username, token: out.token, deviceId: joining.id }
  }
  let official: Signed | null = null
  const provider = async (): Promise<Signed> => {
    official ??= provedSession(v2, OFFICIAL_PROVIDER_ACCOUNT, machines.official.id)
    return official
  }
  let spare: Signed | null = null
  const spareOf = async (): Promise<Signed> => {
    if (spare !== null) return spare
    const by = await provider()
    const joinedSpare = await joined(by, await codeFor(by.token, { current: PASSWORD }), machines.spare)
    v2.accounts.trustMachine(OFFICIAL_PROVIDER_ACCOUNT, joinedSpare.deviceId)
    spare = joinedSpare
    return spare
  }
  const sandboxOf = async (owner: Signed): Promise<Signed> => joined(owner, await codeFor(owner.token, { purpose: 'sandbox' }))
  const offer = (by: Signed, body: Record<string, unknown> = fullOffer()): Promise<Response> => call('PUT', '/v2/provider/offer', body, bearer(by.token))

  return {
    origin,
    dir,
    v2,
    clock,
    machines,
    call,
    host,
    provider,
    spare: spareOf,
    acme: async () => provedSession(v2, ACME, machines.acme.id),
    sandboxOf,
    joined,
    codeFor,
    offer,
    reload: () => createV2(dir, v2Options),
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
