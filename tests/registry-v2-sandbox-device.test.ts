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
import { V2Accounts } from '../registry/src/v2-accounts'
import { forgetGrantRests } from '../registry/src/v2-device-grant'

/**
 * A SANDBOX DEVICE, ONCE JOINED — entered by the account's machines, never
 * entering them. The mark is permanent: no proof made on the sandbox makes it
 * a machine, it mints no code and holds no pass, it cannot act on the owner's
 * other devices, and any trusted machine of the account can tear it down.
 */

const PASSWORD = 'correct horse battery staple'

type Kind = 'desktop' | 'phone' | 'browser' | 'watch'
const device = (kind: Kind = 'desktop', name = 'Mac mini') => ({
  id: randomUUID(),
  kind,
  name,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') }
})

interface World {
  origin: string
  dir: string
  v2: V2Identity
  close: () => Promise<void>
}

async function up(): Promise<World> {
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-sandbox-device-'))
  const v2 = createV2(dir, {
    secondStep: 'legacy',
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000, joinPerMinute: 1000, joinCodesPerHour: 1000 }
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
    dir,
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
  forgetGrantRests()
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
  const username = `sbd${++made}`
  const desk = device()
  const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: desk })
  expect(res.status).toBe(201)
  const out = await bodyOf<{ session: { token: string } }>(res)
  return { username, token: out.session.token, deviceId: desk.id }
}

async function codeFor(token: string, body: Record<string, unknown>): Promise<string> {
  const res = await call('POST', '/v2/me/join-codes', body, bearer(token))
  expect(res.status).toBe(201)
  return (await bodyOf<{ code: string }>(res)).code
}

async function joined(owner: Signed, code: string, joining = device('desktop', 'Sandbox')): Promise<Signed> {
  const res = await call('POST', '/v2/join', { code, device: joining })
  expect(res.status).toBe(201)
  const out = await bodyOf<{ token: string }>(res)
  return { username: owner.username, token: out.token, deviceId: joining.id }
}

const sandboxOf = async (owner: Signed): Promise<Signed> => joined(owner, await codeFor(owner.token, { purpose: 'sandbox' }))
const plainDesktopOf = async (owner: Signed): Promise<Signed> =>
  joined(owner, await codeFor(owner.token, { current: PASSWORD }), device('desktop', 'Mac Studio'))
const stored = (owner: Signed, id: string) => world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === id)

describe('a sandbox never becomes a machine', () => {
  it('the machine pass is refused before any password is looked at — even the right one', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    for (const body of [{ password: PASSWORD }, {}, { password: 'wrong' }]) {
      const res = await call('POST', '/v2/me/device-grant/machine', body, bearer(vm.token))
      expect(res.status, JSON.stringify(body)).toBe(403)
      expect(await errorOf(res)).toBe('sandbox_device')
    }
    expect(stored(owner, vm.deviceId)?.machine).toBeUndefined()
  })

  it('trustMachine leaves it alone, so a sign-in proved on it trusts nothing', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    world.v2.accounts.trustMachine(owner.username, vm.deviceId)
    world.v2.accounts.startSession(owner.username, vm.deviceId, { verifiedBy: 'password' })
    expect(stored(owner, vm.deviceId)?.machine).toBeUndefined()
  })

  it('no pass of any kind: the twelve-hour pass, a phone’s, a watch’s', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const generic = await call('POST', '/v2/me/device-grant', { password: PASSWORD }, bearer(vm.token))
    expect(generic.status).toBe(403)
    expect(await errorOf(generic)).toBe('sandbox_device')
    expect((await call('POST', '/v2/me/device-grant/phone', {}, bearer(vm.token))).status).toBe(403)
    expect((await call('POST', '/v2/me/device-grant/watch', {}, bearer(vm.token))).status).toBe(403)
  })
})

describe('a sandbox cannot act on the owner’s other devices or the account’s ways in', () => {
  const refusedHere = async (res: Response, label: string): Promise<void> => {
    expect(res.status, label).toBe(403)
    expect(await errorOf(res), label).toBe('sandbox_device')
  }

  it('cannot revoke another device; may still leave itself', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await refusedHere(await call('DELETE', `/v2/me/devices/${owner.deviceId}`, { current: PASSWORD }, bearer(vm.token)), 'revoke host')
    expect(stored(owner, owner.deviceId)).toBeDefined()
    expect((await call('DELETE', `/v2/me/devices/${vm.deviceId}`, { current: PASSWORD }, bearer(vm.token))).status).toBe(204)
    expect(stored(owner, vm.deviceId)).toBeUndefined()
  })

  it('cannot change the password, mint rescue codes, or delete the account', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await refusedHere(await call('POST', '/v2/me/password', { current: PASSWORD, next: 'another long enough password' }, bearer(vm.token)), 'password')
    await refusedHere(await call('POST', '/v2/me/recovery-codes', { current: PASSWORD }, bearer(vm.token)), 'recovery')
    await refusedHere(await call('DELETE', '/v2/me', { current: PASSWORD, confirm: owner.username }, bearer(vm.token)), 'delete')
    expect(world.v2.accounts.get(owner.username)).not.toBeNull()
    expect(await world.v2.accounts.verifyPassword(owner.username, PASSWORD)).toBe(true)
  })

  it('cannot answer a sign-in, add or remove a factor, or unlink a provider', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await refusedHere(await call('POST', `/v2/me/approvals/${randomUUID()}`, { decision: 'approve', match: '00' }, bearer(vm.token)), 'approve')
    await refusedHere(await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(vm.token)), 'totp enrol')
    await refusedHere(await call('POST', '/v2/me/totp/confirm', { code: '000000' }, bearer(vm.token)), 'totp confirm')
    await refusedHere(await call('DELETE', '/v2/me/totp', { current: PASSWORD }, bearer(vm.token)), 'totp remove')
    await refusedHere(await call('POST', '/v2/me/passkeys/options', { current: PASSWORD }, bearer(vm.token)), 'passkey options')
    await refusedHere(await call('POST', '/v2/me/passkeys', {}, bearer(vm.token)), 'passkey add')
    await refusedHere(await call('DELETE', `/v2/me/passkeys/${randomUUID()}`, { current: PASSWORD }, bearer(vm.token)), 'passkey remove')
    await refusedHere(await call('DELETE', '/v2/me/links/github', { current: PASSWORD }, bearer(vm.token)), 'unlink')
    // Reading what the account has is not acting on it.
    expect((await call('GET', '/v2/me/factors', undefined, bearer(vm.token))).status).toBe(200)
  })

  it('files its own desktop, but takes no door another machine holds', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const put = (who: Signed, doors?: string[]): Promise<Response> =>
      call('PUT', `/v2/me/desktops/${who.deviceId}`, { name: 'Box', workspaces: [], ...(doors === undefined ? {} : { doors }) }, bearer(who.token))
    expect((await put(owner, ['alpha'])).status).toBe(204)
    expect((await put(vm)).status).toBe(204)
    await refusedHere(await put(vm, ['alpha']), 'take door')
    expect(world.v2.accounts.doorHolder(owner.username, 'alpha')?.deviceId).toBe(owner.deviceId)
    // A door nobody holds is its own to serve.
    expect((await put(vm, ['beta'])).status).toBe(204)
    expect(world.v2.accounts.doorHolder(owner.username, 'beta')?.deviceId).toBe(vm.deviceId)
  })

  it('cannot keep or remove a phone', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await refusedHere(await call('POST', `/v2/me/phones/${randomUUID()}/keep`, {}, bearer(vm.token)), 'keep')
    await refusedHere(await call('POST', `/v2/me/phones/${randomUUID()}/remove`, {}, bearer(vm.token)), 'remove')
  })
})

describe('DELETE /v2/me/sandboxes/:id — a trusted machine tears a sandbox down', () => {
  it('revokes it everywhere: sessions end and the id is published', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const res = await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))
    expect(res.status).toBe(204)
    expect(stored(owner, vm.deviceId)).toBeUndefined()
    expect(world.v2.accounts.revokedFor(owner.username)).toContain(vm.deviceId)
    expect((await call('GET', '/v2/me', undefined, bearer(vm.token))).status).toBe(401)
    const keys = await bodyOf<{ revoked: string[] }>(await call('GET', '/v2/keys'))
    expect(keys.revoked).toContain(vm.deviceId)
  })

  it('any trusted machine of the account may, not only the one that vouched', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const other = await plainDesktopOf(owner)
    expect((await call('POST', '/v2/me/device-grant/machine', { password: PASSWORD }, bearer(other.token))).status).toBe(201)
    expect((await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(other.token))).status).toBe(204)
  })

  it('refuses a caller that is not a trusted machine, or is a sandbox', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const sibling = await sandboxOf(owner)
    const unproved = await plainDesktopOf(owner)
    const phone = await joined(owner, await codeFor(owner.token, { current: PASSWORD }), device('phone', 'iPhone'))
    for (const [label, who] of [['unproved desktop', unproved], ['sandbox', sibling], ['phone', phone]] as const) {
      const res = await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(who.token))
      expect(res.status, label).toBe(403)
      expect(await errorOf(res), label).toBe('not_sandbox_host')
    }
    expect(stored(owner, vm.deviceId)).toBeDefined()
    expect((await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`)).status).toBe(401)
  })

  it('answers not_found for a device that is not this account’s sandbox', async () => {
    const owner = await host()
    const unproved = await plainDesktopOf(owner)
    const stranger = await host()
    const theirs = await sandboxOf(stranger)
    for (const [label, id] of [
      ['a plain desktop', unproved.deviceId],
      ['the host itself', owner.deviceId],
      ['another account’s sandbox', theirs.deviceId],
      ['nothing at all', randomUUID()]
    ] as const) {
      const res = await call('DELETE', `/v2/me/sandboxes/${id}`, undefined, bearer(owner.token))
      expect(res.status, label).toBe(404)
      expect(await errorOf(res), label).toBe('not_found')
    }
    expect(stored(owner, unproved.deviceId)).toBeDefined()
    expect(stored(stranger, theirs.deviceId)).toBeDefined()
  })
})

describe('the account sees its sandboxes, and only the account', () => {
  it('/v2/me, /v2/me/devices and /v2/me/desktops carry sandbox {by, at} on the sandbox alone', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    expect((await call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [] }, bearer(vm.token))).status).toBe(204)
    expect((await call('PUT', `/v2/me/desktops/${owner.deviceId}`, { name: 'Mac mini', workspaces: [] }, bearer(owner.token))).status).toBe(204)

    type Row = { id: string; sandbox?: { by: string; at: number } }
    const me = await bodyOf<{ devices: Row[] }>(await call('GET', '/v2/me', undefined, bearer(owner.token)))
    expect(me.devices.find((d) => d.id === vm.deviceId)?.sandbox).toEqual({ by: owner.deviceId, at: expect.any(Number) })
    expect(me.devices.find((d) => d.id === owner.deviceId)?.sandbox).toBeUndefined()

    const list = await bodyOf<{ devices: Row[] }>(await call('GET', '/v2/me/devices', undefined, bearer(owner.token)))
    expect(list.devices.find((d) => d.id === vm.deviceId)?.sandbox?.by).toBe(owner.deviceId)

    type Desk = { deviceId: string; sandbox?: { by: string; at: number } }
    const desktops = await bodyOf<Desk[]>(await call('GET', '/v2/me/desktops', undefined, bearer(owner.token)))
    expect(desktops.find((d) => d.deviceId === vm.deviceId)?.sandbox?.by).toBe(owner.deviceId)
    expect(desktops.find((d) => d.deviceId === owner.deviceId)?.sandbox).toBeUndefined()

    const profile = await call('GET', `/v2/accounts/${owner.username}`)
    expect(JSON.stringify(await profile.json())).not.toContain('sandbox')
  })

  it('the mark survives the store being read again from disk', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const before = stored(owner, vm.deviceId)?.sandbox
    expect(before?.by).toBe(owner.deviceId)
    const reread = new V2Accounts(world.dir)
    expect(reread.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox).toEqual(before)
    // And it still holds there: the reloaded store trusts it no more than the live one.
    reread.trustMachine(owner.username, vm.deviceId)
    expect(reread.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.machine).toBeUndefined()
  })
})
