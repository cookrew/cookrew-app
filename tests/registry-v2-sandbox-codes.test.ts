import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
import { createV2, type V2Identity } from '../registry/src/v2-routes'
import { JoinCodes, SANDBOX_CODES_MAX, isJoinPurpose } from '../registry/src/v2-join-codes'

/**
 * A SANDBOX DEVICE'S CODE — minted by the host machine, spent by the microVM.
 *
 * A sandbox joins the account as a desktop that the account's machines may
 * enter and that may never enter them. The host already holds full machine
 * trust, so its code needs no step-up; what it mints is strictly less than
 * what it holds. These are the code's half: who may mint one, how many live,
 * and what spending one makes.
 */

const PASSWORD = 'correct horse battery staple'

type Kind = 'desktop' | 'phone' | 'browser' | 'watch'
const device = (kind: Kind = 'desktop', name = 'Mac mini') => ({
  id: randomUUID(),
  kind,
  name,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') }
})

/* ── the store, on its own ─────────────────────────────────────────────────── */

describe('the join-code store, with sandbox codes', () => {
  it('knows the purpose', () => {
    expect(isJoinPurpose('sandbox')).toBe(true)
    expect(isJoinPurpose('sandboxes')).toBe(false)
  })

  it('a sandbox code and a plain code do not retire each other', () => {
    const codes = new JoinCodes()
    const plain = codes.mint('drej')
    const sandbox = codes.mint('drej', 'sandbox', 'host-1')
    const phone = codes.mint('drej', 'phone', 'host-1')
    // The phone's code retired the plain one (one live per account, as before)…
    expect(codes.spend(plain.code)).toBeNull()
    // …and neither retired the sandbox's.
    expect(codes.spend(sandbox.code)).toMatchObject({ username: 'drej', purpose: 'sandbox', by: 'host-1' })
    expect(codes.spend(phone.code)).toMatchObject({ purpose: 'phone' })
  })

  it('keeps several sandbox codes live, bounded, the oldest dropped', () => {
    let clock = 1_000
    const codes = new JoinCodes(() => clock)
    const minted = Array.from({ length: SANDBOX_CODES_MAX + 1 }, () => {
      clock += 1
      return codes.mint('drej', 'sandbox', 'host-1')
    })
    expect(SANDBOX_CODES_MAX).toBe(10)
    expect(codes.spend(minted[0].code)).toBeNull()
    for (const held of minted.slice(1)) expect(codes.spend(held.code)?.purpose).toBe('sandbox')
  })

  it('the bound is per account', () => {
    const codes = new JoinCodes()
    const theirs = codes.mint('stranger', 'sandbox', 'host-9')
    for (let i = 0; i < SANDBOX_CODES_MAX; i += 1) codes.mint('drej', 'sandbox', 'host-1')
    expect(codes.spend(theirs.code)?.username).toBe('stranger')
  })

  it('a sheet that reopened is shown the plain code, never a sandbox one', () => {
    const codes = new JoinCodes()
    codes.mint('drej', 'sandbox', 'host-1')
    expect(codes.liveFor('drej')).toBeNull()
    const plain = codes.mint('drej')
    expect(codes.liveFor('drej')?.code).toBe(plain.code)
  })

  it('"Not me" ends the sandbox codes too', () => {
    const codes = new JoinCodes()
    const sandbox = codes.mint('drej', 'sandbox', 'host-1')
    codes.voidFor('drej')
    expect(codes.spend(sandbox.code)).toBeNull()
  })
})

/* ── the routes, on the real router ────────────────────────────────────────── */

interface World {
  origin: string
  v2: V2Identity
  close: () => Promise<void>
}

async function up(): Promise<World> {
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-sandbox-codes-'))
  const v2 = createV2(dir, {
    secondStep: 'legacy',
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000, joinPerMinute: 1000 }
  })
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    v2,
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

let world: World
beforeAll(async () => {
  world = await up()
})
afterAll(async () => {
  await world.close()
})

const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${world.origin}${p}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual'
  })
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
const bodyOf = async <T>(res: Response): Promise<T> => (await res.json()) as T
const errorOf = async (res: Response): Promise<string> => (await bodyOf<{ error: string }>(res)).error

interface Signed {
  username: string
  token: string
  deviceId: string
}

let made = 0
/** A new account whose first desktop proved the password on it: a trusted machine. */
async function host(): Promise<Signed> {
  const username = `sbx${++made}`
  const desk = device()
  const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: desk })
  expect(res.status).toBe(201)
  const out = await bodyOf<{ session: { token: string } }>(res)
  return { username, token: out.session.token, deviceId: desk.id }
}

const mintSandbox = (token: string): Promise<Response> => call('POST', '/v2/me/join-codes', { purpose: 'sandbox' }, bearer(token))

async function sandboxCode(token: string): Promise<string> {
  const res = await mintSandbox(token)
  expect(res.status).toBe(201)
  return (await bodyOf<{ code: string }>(res)).code
}

async function plainCode(token: string): Promise<string> {
  const res = await call('POST', '/v2/me/join-codes', { current: PASSWORD }, bearer(token))
  expect(res.status).toBe(201)
  return (await bodyOf<{ code: string }>(res)).code
}

/** A device joined with a code: nothing proved on it. */
async function joined(owner: Signed, code: string, joining = device('desktop', 'Sandbox')): Promise<Signed> {
  const res = await call('POST', '/v2/join', { code, device: joining })
  expect(res.status).toBe(201)
  const out = await bodyOf<{ token: string }>(res)
  return { username: owner.username, token: out.token, deviceId: joining.id }
}

describe('POST /v2/me/join-codes {purpose: "sandbox"} — the host mints', () => {
  it('a trusted machine mints with no step-up, in the usual shape', async () => {
    const owner = await host()
    const res = await mintSandbox(owner.token)
    expect(res.status).toBe(201)
    const out = await bodyOf<{ code: string; url: string; qr: unknown; expiresAt: number }>(res)
    expect(out.code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/)
    expect(out.url).toContain(`/join#${out.code}`)
    expect(Array.isArray(out.qr)).toBe(true)
    expect(out.expiresAt).toBeGreaterThan(Date.now())
  })

  it('a desktop that never proved itself is not a host', async () => {
    const owner = await host()
    const desk = await joined(owner, await plainCode(owner.token), device('desktop', 'Mac Studio'))
    const res = await mintSandbox(desk.token)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toBe('not_sandbox_host')
  })

  it('a phone is not a host', async () => {
    const owner = await host()
    const phone = await joined(owner, await plainCode(owner.token), device('phone', 'iPhone'))
    const res = await mintSandbox(phone.token)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toBe('not_sandbox_host')
  })

  it('a sandbox mints no code of any purpose', async () => {
    const owner = await host()
    const sandbox = await joined(owner, await sandboxCode(owner.token))
    for (const body of [{ purpose: 'sandbox' }, { current: PASSWORD }, { current: PASSWORD, purpose: 'phone' }, { current: PASSWORD, purpose: 'watch' }]) {
      const res = await call('POST', '/v2/me/join-codes', body, bearer(sandbox.token))
      expect(res.status, JSON.stringify(body)).toBe(403)
      expect(await errorOf(res)).toBe('sandbox_device')
    }
  })

  it('"Not me" still locks it', async () => {
    const owner = await host()
    world.v2.factors.store.setMustChangePassword(owner.username, true)
    const res = await mintSandbox(owner.token)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toBe('password_change_required')
  })

  it('caps at thirty an hour for one account, on a limiter of its own', async () => {
    const owner = await host()
    for (let i = 0; i < 30; i += 1) expect((await mintSandbox(owner.token)).status).toBe(201)
    const over = await mintSandbox(owner.token)
    expect(over.status).toBe(429)
    expect(over.headers.get('retry-after')).toBe('3600')
    // The plain code's six an hour were not spent by the sandboxes.
    expect((await call('POST', '/v2/me/join-codes', { current: PASSWORD }, bearer(owner.token))).status).toBe(201)
  })

  it('a sandbox code and a plain code minted together both still join', async () => {
    const owner = await host()
    const sandbox = await sandboxCode(owner.token)
    const plain = await plainCode(owner.token)
    const second = await sandboxCode(owner.token)
    expect((await call('POST', '/v2/join', { code: sandbox, device: device('desktop', 'Sandbox A') })).status).toBe(201)
    expect((await call('POST', '/v2/join', { code: plain, device: device('desktop', 'Mac Studio') })).status).toBe(201)
    expect((await call('POST', '/v2/join', { code: second, device: device('desktop', 'Sandbox B') })).status).toBe(201)
  })
})

describe('POST /v2/join with a sandbox code — the microVM joins', () => {
  it('joins a desktop marked a sandbox of the host that vouched', async () => {
    const owner = await host()
    const code = await sandboxCode(owner.token)
    const joining = device('desktop', 'Sandbox')
    const res = await call('POST', '/v2/join', { code, device: joining })
    expect(res.status).toBe(201)
    const out = await bodyOf<{ token: string; deviceId: string; username: string; hasPassword: boolean }>(res)
    expect(out).toMatchObject({ deviceId: joining.id, username: owner.username, hasPassword: true })
    expect(typeof out.token).toBe('string')
    const stored = world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === joining.id)
    expect(stored?.kind).toBe('desktop')
    expect(stored?.sandbox?.by).toBe(owner.deviceId)
    expect(typeof stored?.sandbox?.at).toBe('number')
    expect(stored?.machine).toBeUndefined()
  })

  it('joins nothing but a desktop', async () => {
    const owner = await host()
    for (const kind of ['phone', 'watch', 'browser'] as const) {
      const res = await call('POST', '/v2/join', { code: await sandboxCode(owner.token), device: device(kind, 'Not a VM') })
      expect(res.status, kind).toBe(400)
      expect(await errorOf(res)).toBe('bad_device')
    }
  })

  it('never re-marks a device the account already knows', async () => {
    const owner = await host()
    // The host itself, same id and key…
    const own = world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === owner.deviceId)
    const again = { id: owner.deviceId, kind: 'desktop', name: 'Mac mini', jwk: own?.jwk }
    const res = await call('POST', '/v2/join', { code: await sandboxCode(owner.token), device: again })
    expect(res.status).toBe(400)
    expect(await errorOf(res)).toBe('bad_device')
    // …or a desktop joined plainly.
    const plainDesk = device('desktop', 'Mac Studio')
    await joined(owner, await plainCode(owner.token), plainDesk)
    const second = await call('POST', '/v2/join', { code: await sandboxCode(owner.token), device: plainDesk })
    expect(second.status).toBe(400)
    const stored = world.v2.accounts.get(owner.username)?.devices
    expect(stored?.find((d) => d.id === owner.deviceId)?.sandbox).toBeUndefined()
    expect(stored?.find((d) => d.id === plainDesk.id)?.sandbox).toBeUndefined()
  })

  it('a sandbox that joins again with a new sandbox code stays one', async () => {
    const owner = await host()
    const vm = device('desktop', 'Sandbox')
    await joined(owner, await sandboxCode(owner.token), vm)
    expect((await call('POST', '/v2/join', { code: await sandboxCode(owner.token), device: vm })).status).toBe(201)
    expect(world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === vm.id)?.sandbox?.by).toBe(owner.deviceId)
  })

  it('a sandbox that joins again with a plain code keeps its mark, and stays a desktop', async () => {
    const owner = await host()
    const vm = device('desktop', 'Sandbox')
    await joined(owner, await sandboxCode(owner.token), vm)
    expect((await call('POST', '/v2/join', { code: await plainCode(owner.token), device: vm })).status).toBe(201)
    expect(world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === vm.id)?.sandbox?.by).toBe(owner.deviceId)
    const asPhone = await call('POST', '/v2/join', { code: await plainCode(owner.token), device: { ...vm, kind: 'phone' } })
    expect(asPhone.status).toBe(400)
  })
})
