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
import { V2Accounts, SANDBOX_GUESTS_MAX } from '../registry/src/v2-accounts'
import { GUEST_PASS_TTL_MS, type V2Scope } from '../registry/src/v2-tokens'
import { jwkThumbprint } from '../src/shared/jwk-thumbprint'
import {
  v2AnyGrantClaimsFor,
  v2CallClaimsFor,
  v2GrantClaimsFor,
  v2MachineGrantClaimsFor,
  v2PhoneGrantClaimsFor,
  v2WatchGrantClaimsFor,
  verifyV2Grant
} from '../src/main/v2-call-token'

/**
 * GUESTS IN A SANDBOX (S6) — other accounts invited into ONE sandbox device.
 *
 * The owner's trusted machine names who may come in; a guest asks the registry
 * for a short pass into that one device, bound to the guest's own device key;
 * no verifier of an owner's pass reads it as one. Removing a guest stops new
 * passes at once.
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
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-sandbox-guests-'))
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
  jwk: Record<string, string>
}

let made = 0
async function host(prefix = 'own'): Promise<Signed> {
  const username = `${prefix}${++made}`
  const desk = device()
  const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: desk })
  expect(res.status).toBe(201)
  const out = await bodyOf<{ session: { token: string } }>(res)
  return { username, token: out.session.token, deviceId: desk.id, jwk: desk.jwk }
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
  return { username: owner.username, token: out.token, deviceId: joining.id, jwk: joining.jwk }
}

const sandboxOf = async (owner: Signed, name = 'Sandbox'): Promise<Signed> =>
  joined(owner, await codeFor(owner.token, { purpose: 'sandbox' }), device('desktop', name))
const putGuests = (who: Signed, deviceId: string, usernames: unknown): Promise<Response> =>
  call('PUT', `/v2/me/sandboxes/${deviceId}/guests`, { usernames }, bearer(who.token))
const askPass = (who: Signed, owner: string, deviceId: string): Promise<Response> =>
  call('POST', '/v2/guest-pass', { owner, deviceId }, bearer(who.token))

async function passFor(who: Signed, owner: string, deviceId: string): Promise<{ pass: string; exp: number }> {
  const res = await askPass(who, owner, deviceId)
  expect(res.status).toBe(201)
  return bodyOf<{ pass: string; exp: number }>(res)
}

const claimsOf = (token: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>

describe('PUT /v2/me/sandboxes/:id/guests — the owner names who may come in', () => {
  it('replaces the list, normalised, and shows it on the owner’s rows', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    const bo = await host('bo')
    const res = await putGuests(owner, vm.deviceId, [` ${ana.username.toUpperCase()} `, bo.username, ana.username])
    expect(res.status).toBe(200)
    expect(await bodyOf(res)).toEqual({ deviceId: vm.deviceId, guests: [ana.username, bo.username] })
    expect((await putGuests(owner, vm.deviceId, [bo.username])).status).toBe(200)

    expect((await call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [] }, bearer(vm.token))).status).toBe(204)
    type Row = { id: string; sandbox?: { by: string; at: number; guests?: string[]; roomId?: string; roomOwner?: string } }
    const me = await bodyOf<{ devices: Row[] }>(await call('GET', '/v2/me', undefined, bearer(owner.token)))
    // A guest list makes the sandbox's room (v2-rooms.ts), and its row names it and who manages it.
    expect(me.devices.find((d) => d.id === vm.deviceId)?.sandbox).toEqual({
      by: owner.deviceId,
      at: expect.any(Number),
      guests: [bo.username],
      roomId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      roomOwner: owner.username,
      roomState: 'open'
    })
    const desks = await bodyOf<{ deviceId: string; sandbox?: { guests?: string[] } }[]>(await call('GET', '/v2/me/desktops', undefined, bearer(owner.token)))
    expect(desks.find((d) => d.deviceId === vm.deviceId)?.sandbox?.guests).toEqual([bo.username])

    // An empty list is a list: nobody is a guest, and the field goes.
    expect(await bodyOf(await putGuests(owner, vm.deviceId, []))).toEqual({ deviceId: vm.deviceId, guests: [] })
    expect(world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.guests).toBeUndefined()
  })

  it('refuses a caller that is a sandbox, an unproved desktop or a phone', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const unproved = await joined(owner, await codeFor(owner.token, { current: PASSWORD }), device('desktop', 'Mac Studio'))
    const phone = await joined(owner, await codeFor(owner.token, { current: PASSWORD }), device('phone', 'iPhone'))
    for (const [label, who] of [['sandbox', vm], ['unproved', unproved], ['phone', phone]] as const) {
      const res = await putGuests(who, vm.deviceId, [])
      expect(res.status, label).toBe(403)
      expect(await errorOf(res), label).toBe('not_sandbox_host')
    }
  })

  it('answers not_found for a device that is not this account’s sandbox', async () => {
    const owner = await host()
    const stranger = await host()
    const theirs = await sandboxOf(stranger)
    for (const id of [owner.deviceId, theirs.deviceId, randomUUID()]) {
      const res = await putGuests(owner, id, [])
      expect(res.status).toBe(404)
      expect(await errorOf(res)).toBe('not_found')
    }
  })

  it('names the usernames nobody holds, and changes nothing', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const res = await putGuests(owner, vm.deviceId, [ana.username, 'nobody-here', 'Bad Name!'])
    expect(res.status).toBe(400)
    expect(await bodyOf(res)).toMatchObject({ error: 'unknown_user', usernames: ['nobody-here', 'bad name!'] })
    expect(world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.guests).toEqual([ana.username])
  })

  it('refuses the owner’s own name, more than twenty, and a list that is not one', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const self = await putGuests(owner, vm.deviceId, [owner.username])
    expect(self.status).toBe(400)
    expect(await errorOf(self)).toBe('bad_guests')
    expect(SANDBOX_GUESTS_MAX).toBe(20)
    const many = Array.from({ length: SANDBOX_GUESTS_MAX + 1 }, (_, i) => `guest-${i}`)
    const tooMany = await putGuests(owner, vm.deviceId, many)
    expect(tooMany.status).toBe(400)
    expect(await errorOf(tooMany)).toBe('bad_guests')
    for (const bad of ['ana', [1], null, [{}]]) {
      const res = await putGuests(owner, vm.deviceId, bad)
      expect(res.status, JSON.stringify(bad)).toBe(400)
      expect(await errorOf(res)).toBe('bad_guests')
    }
  })

  it('goes with the device: a revoked sandbox lists nobody', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    expect((await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    expect(await bodyOf(await call('GET', '/v2/me/guest-of', undefined, bearer(ana.token)))).toEqual({ rooms: [] })
    expect((await askPass(ana, owner.username, vm.deviceId)).status).toBe(403)
  })
})

describe('GET /v2/me/guest-of — the rooms a person is invited to', () => {
  it('lists every sandbox of any account that names the caller, for any of the caller’s devices', async () => {
    const one = await host()
    const two = await host()
    const a = await sandboxOf(one, 'Room A')
    const b = await sandboxOf(two, 'Room B')
    const c = await sandboxOf(two, 'Room C')
    const ana = await host('ana')
    const anaPhone = await joined(ana, await codeFor(ana.token, { current: PASSWORD }), device('phone', 'iPhone'))
    expect((await putGuests(one, a.deviceId, [ana.username])).status).toBe(200)
    expect((await putGuests(two, b.deviceId, [ana.username])).status).toBe(200)
    expect((await putGuests(two, c.deviceId, [])).status).toBe(200)
    for (const who of [ana, anaPhone]) {
      const res = await call('GET', '/v2/me/guest-of', undefined, bearer(who.token))
      expect(res.status).toBe(200)
      const out = await bodyOf<{ rooms: { owner: string; deviceId: string; name: string; online?: boolean }[] }>(res)
      const rooms = [...out.rooms].sort((x, y) => x.name.localeCompare(y.name))
      expect(rooms).toMatchObject([
        { owner: one.username, deviceId: a.deviceId, name: 'Room A' },
        { owner: two.username, deviceId: b.deviceId, name: 'Room B' }
      ])
      for (const room of rooms) expect(room.online === undefined || typeof room.online === 'boolean').toBe(true)
    }
    expect((await call('GET', '/v2/me/guest-of')).status).toBe(401)
  })

  it('is rebuilt from disk: a store read again knows the same rooms', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner, 'Persisted')
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const reread = new V2Accounts(world.dir)
    expect(reread.guestRoomsOf(ana.username)).toEqual([{ owner: owner.username, deviceId: vm.deviceId, name: 'Persisted' }])
    expect(reread.guestRoom(ana.username, vm.deviceId)?.owner).toBe(owner.username)
    expect(reread.guestRoom(owner.username, vm.deviceId)).toBeNull()
  })
})

describe('POST /v2/guest-pass — a short pass into one sandbox, for one guest device', () => {
  it('mints for a listed guest, bound to the guest’s device key', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const before = Date.now()
    const { pass, exp } = await passFor(ana, owner.username, vm.deviceId)
    expect(exp).toBeGreaterThan(before)
    expect(exp).toBeLessThanOrEqual(Date.now() + GUEST_PASS_TTL_MS)
    expect(GUEST_PASS_TTL_MS).toBe(10 * 60 * 1000)
    const claims = world.v2.tokens.verify(pass, 'guest')
    expect(claims).toMatchObject({
      sub: ana.username,
      owner: owner.username,
      dev: vm.deviceId,
      gdev: ana.deviceId,
      jkt: jwkThumbprint(ana.jwk),
      scope: 'guest'
    })
    expect(typeof claims?.sid).toBe('string')
  })

  it('answers not_guest alike for a device that lists someone else, one that is not a sandbox, and nothing', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    const bo = await host('bo')
    expect((await putGuests(owner, vm.deviceId, [bo.username])).status).toBe(200)
    for (const [ownerName, id] of [
      [owner.username, vm.deviceId],
      [owner.username, owner.deviceId],
      [owner.username, randomUUID()],
      ['nobody-at-all', vm.deviceId]
    ] as const) {
      const res = await askPass(ana, ownerName, id)
      expect(res.status).toBe(403)
      expect(await bodyOf(res)).toMatchObject({ error: 'not_guest' })
    }
    // The owner is not a guest of their own sandbox: they enter it as a machine of the account.
    expect((await askPass(owner, owner.username, vm.deviceId)).status).toBe(403)
    expect((await call('POST', '/v2/guest-pass', { owner: owner.username, deviceId: vm.deviceId })).status).toBe(401)
  })

  it('a guest taken off the list gets no pass from that moment', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    await passFor(ana, owner.username, vm.deviceId)
    expect((await putGuests(owner, vm.deviceId, [])).status).toBe(200)
    const res = await askPass(ana, owner.username, vm.deviceId)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toBe('not_guest')
  })

  it('a pass dies with the guest’s device or sitting, and with the sandbox', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    const anaPhone = await joined(ana, await codeFor(ana.token, { current: PASSWORD }), device('phone', 'iPhone'))
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const fromPhone = (await passFor(anaPhone, owner.username, vm.deviceId)).pass
    const fromDesk = (await passFor(ana, owner.username, vm.deviceId)).pass
    expect(world.v2.tokens.verify(fromPhone, 'guest')).not.toBeNull()
    // The guest's phone is revoked by the guest: its pass stops verifying.
    expect((await call('DELETE', `/v2/me/devices/${anaPhone.deviceId}`, { current: PASSWORD }, bearer(ana.token))).status).toBe(204)
    expect(world.v2.tokens.verify(fromPhone, 'guest')).toBeNull()
    expect(world.v2.tokens.verify(fromDesk, 'guest')).not.toBeNull()
    // The sandbox is torn down: every pass into it stops.
    expect((await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    expect(world.v2.tokens.verify(fromDesk, 'guest')).toBeNull()
  })

  it('the console is a device of the guest too: its session (via console) mints a pass bound to the console’s own key', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    // A console page of ana's: a P-256 key of its own, signed in through the console.
    const page = { id: randomUUID(), kind: 'phone' as const, name: 'Console on iPhone', jwk: { kty: 'EC', crv: 'P-256', x: randomBytes(32).toString('base64url'), y: randomBytes(32).toString('base64url') } }
    expect(world.v2.accounts.attachDevice(ana.username, page).ok).toBe(true)
    const sitting = world.v2.accounts.startSession(ana.username, page.id, { via: 'console' })
    expect(sitting).not.toBeNull()
    const token = world.v2.tokens.mintSession(ana.username, page.id, sitting!.jti, undefined, 'console').token
    const res = await call('POST', '/v2/guest-pass', { owner: owner.username, deviceId: vm.deviceId }, bearer(token))
    expect(res.status).toBe(201)
    const { pass } = await bodyOf<{ pass: string }>(res)
    expect(world.v2.tokens.verify(pass, 'guest')).toMatchObject({ sub: ana.username, dev: vm.deviceId, gdev: page.id, jkt: jwkThumbprint(page.jwk) })
    // Still a guest's pass and nothing more: a stranger's console is refused alike.
    const bo = await host('bo')
    const boPage = { ...page, id: randomUUID() }
    expect(world.v2.accounts.attachDevice(bo.username, boPage).ok).toBe(true)
    const boSitting = world.v2.accounts.startSession(bo.username, boPage.id, { via: 'console' })
    const boToken = world.v2.tokens.mintSession(bo.username, boPage.id, boSitting!.jti, undefined, 'console').token
    const refused = await call('POST', '/v2/guest-pass', { owner: owner.username, deviceId: vm.deviceId }, bearer(boToken))
    expect(refused.status).toBe(403)
    expect(await errorOf(refused)).toBe('not_guest')
  })

  it('a sandbox is nobody’s guest, and "Not me" on the guest’s account stops passes', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    const anaBox = await sandboxOf(ana)
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const boxed = await askPass(anaBox, owner.username, vm.deviceId)
    expect(boxed.status).toBe(403)
    expect(await errorOf(boxed)).toBe('sandbox_device')
    world.v2.factors.store.setMustChangePassword(ana.username, true)
    const locked = await askPass(ana, owner.username, vm.deviceId)
    expect(locked.status).toBe(403)
    expect(await errorOf(locked)).toBe('password_change_required')
  })
})

describe('a guest pass is nobody’s owner pass', () => {
  it('no other scope reads it here, and no route takes it for a session', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const { pass } = await passFor(ana, owner.username, vm.deviceId)
    const others: V2Scope[] = ['session', 'call', 'canvas', 'grant', 'watch-grant', 'machine-grant', 'phone-grant']
    for (const scope of others) expect(world.v2.tokens.verify(pass, scope), scope).toBeNull()
    expect((await call('GET', '/v2/me', undefined, bearer(pass))).status).toBe(401)
    expect((await call('POST', '/v2/guest-pass', { owner: owner.username, deviceId: vm.deviceId }, bearer(pass))).status).toBe(401)
  })

  it('no verifier a machine runs reads it as a device, watch, machine or phone pass, or as a call token', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('ana')
    expect((await putGuests(owner, vm.deviceId, [ana.username])).status).toBe(200)
    const { pass } = await passFor(ana, owner.username, vm.deviceId)
    const now = Date.now()
    expect(v2GrantClaimsFor(pass, now)).toBeNull()
    expect(v2WatchGrantClaimsFor(pass, now)).toBeNull()
    expect(v2MachineGrantClaimsFor(pass, now)).toBeNull()
    expect(v2PhoneGrantClaimsFor(pass, now)).toBeNull()
    expect(v2AnyGrantClaimsFor(pass, now)).toBeNull()
    expect(v2CallClaimsFor(pass, `@${owner.username}/alpha`, now)).toBeNull()
    const material = await bodyOf<{ jwk: Record<string, unknown>; revoked: string[] }>(await call('GET', '/v2/keys'))
    expect(verifyV2Grant(pass, material, now)).toBeNull()
    // It is the registry's signature all the same: the claims are what keep it a guest's.
    expect(claimsOf(pass).scope).toBe('guest')
  })
})
