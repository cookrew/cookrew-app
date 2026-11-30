import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RoomStore, ROOMS_FILE } from '../registry/src/v2-rooms'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'
import type { SandboxOrder } from '../src/shared/cloud'

/**
 * ROOMS — THE HARDENING a security review asked for: a HEAD writes nothing,
 * a room whose time ran out refuses at the gate, the legacy guest route keeps
 * the same password gate as the room routes, saves are coalesced, and a
 * tampered store record is dropped.
 */

let world: CloudWorld
let provider: Signed
beforeAll(async () => {
  world = await cloudWorld()
  provider = await world.provider()
  expect((await world.offer(provider, fullOffer(64))).status).toBe(200)
})
afterAll(async () => {
  await world.close()
})

const roomOf = (who: Signed, deviceId: string) => world.v2.rooms.forDevice(deviceId)

describe('a HEAD writes nothing', () => {
  it('HEAD /v2/me/rooms lists without making a room', async () => {
    const owner = await world.host('head')
    const vm = await world.sandboxOf(owner)
    const res = await world.call('HEAD', '/v2/me/rooms', undefined, bearer(owner.token))
    expect(res.status).toBe(200)
    expect(roomOf(owner, vm.deviceId)).toBeNull()
    // GET still makes it, as the contract says it may.
    expect((await world.call('GET', '/v2/me/rooms', undefined, bearer(owner.token))).status).toBe(200)
    expect(roomOf(owner, vm.deviceId)).toMatchObject({ state: 'open' })
  })
})

describe('a room whose time ran out refuses at the gate', () => {
  it('answers room_ended once its order passed endsAt, even before a sweep has ended it', async () => {
    const user = await world.host('late')
    const placed = await bodyOf<SandboxOrder>(await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token)))
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'starting' }, bearer(provider.token))).status).toBe(200)
    const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token)))
    const vm = await world.joined(user, code.code, device('desktop', 'Timed VM'))
    const room = roomOf(user, vm.deviceId)
    expect(room).toMatchObject({ state: 'open' })
    expect(room?.endsAt).toBeGreaterThan(0)
    // The clock passes the order's end, and nothing has swept or settled yet.
    world.clock.now = (room?.endsAt ?? 0) + 1
    const res = await world.call('PUT', `/v2/rooms/${room?.id ?? ''}/members`, { usernames: [] }, bearer(user.token))
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('room_ended')
    expect(roomOf(user, vm.deviceId)?.state).toBe('ended')
  })
})

describe('the legacy guest route keeps the password gate', () => {
  it('refuses while the account is under “Not me”, as a room change does', async () => {
    const owner = await world.host('pw')
    const vm = await world.sandboxOf(owner)
    const ana = await world.host('ana')
    world.v2.factors.store.setMustChangePassword(owner.username, true)
    try {
      const legacy = await world.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [ana.username] }, bearer(owner.token))
      expect(legacy.status).toBe(403)
      expect(await errorOf(legacy)).toBe('password_change_required')
      // A well-formed room id, so the password gate is what answers (not the id check).
      const room = await world.call('PUT', `/v2/rooms/${'A'.repeat(22)}/members`, { usernames: [] }, bearer(owner.token))
      expect(room.status).toBe(403)
      expect(await errorOf(room)).toBe('password_change_required')
    } finally {
      world.v2.factors.store.setMustChangePassword(owner.username, false)
    }
  })
})

const dir = (): string => mkdtempSync(path.join(tmpdir(), 'v2-rooms-saves-'))
/** A device id the store accepts as one: the last hex digit varies, the rest is fixed. */
const uuid = (n: number): string => `11111111-1111-4111-8111-${n.toString(16).padStart(12, '0')}`

describe('saves are coalesced', () => {
  it('one batch of opens writes the file once', () => {
    const base = dir()
    try {
      const store = new RoomStore(base)
      store.batch(() => {
        for (let i = 0; i < 20; i++) store.open({ deviceId: uuid(i), account: 'owner', guests: [], endsAt: 0 })
      })
      expect(store.writes()).toBe(1)
      store.flush()
      const held = JSON.parse(readFileSync(path.join(base, ROOMS_FILE), 'utf8')) as { rooms: unknown[] }
      expect(held.rooms).toHaveLength(20)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('rapid changes inside one batch are one write, and a flush makes them durable', () => {
    const base = dir()
    try {
      const store = new RoomStore(base)
      store.open({ deviceId: uuid(0), account: 'owner', guests: [], endsAt: 0 })
      const before = store.writes()
      store.batch(() => {
        for (let i = 0; i < 10; i++) store.change(uuid(0), { guests: [`g${i}`] })
      })
      expect(store.writes() - before).toBe(1)
      store.flush()
      const reread = new RoomStore(base)
      expect(reread.forDevice(uuid(0))?.guests).toEqual(['g9'])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

describe('a tampered record is dropped, not trusted', () => {
  it('keeps the valid rooms and drops ids, member lists and times that break the contract', () => {
    const base = dir()
    try {
      const good = {
        id: 'A'.repeat(22),
        deviceId: '11111111-1111-4111-8111-111111111111',
        account: 'owner',
        owner: 'owner',
        guests: ['ana'],
        state: 'open',
        workspace: 'main',
        createdAt: 1,
        updatedAt: 1,
        endsAt: 0,
        lastMessageAt: 0
      }
      const bad = [
        { ...good, id: 'short' },
        { ...good, id: `${'A'.repeat(21)}!` },
        { ...good, guests: Array.from({ length: 21 }, (_, i) => `g${i}`) },
        { ...good, guests: [''] },
        { ...good, guests: ['x'.repeat(65)] },
        { ...good, workspace: 'w'.repeat(81) },
        { ...good, createdAt: -1 },
        { ...good, endsAt: Number.NaN },
        { ...good, lastMessageAt: 1.5 },
        { ...good, state: 'gone' },
        { ...good, account: '' }
      ]
      writeFileSync(path.join(base, ROOMS_FILE), JSON.stringify({ version: 1, rooms: [good, ...bad] }))
      const store = new RoomStore(base)
      expect(store.size()).toBe(1)
      expect(store.byRoomId('A'.repeat(22))).not.toBeNull()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

describe('the row says whether its room is open or ended', () => {
  type Row = { id: string; sandbox?: { roomId?: string; roomOwner?: string; roomState?: string } }
  const rowOn = async (path: string, who: Signed, deviceId: string): Promise<Row | undefined> => {
    const res = await world.call('GET', path, undefined, bearer(who.token))
    expect(res.status).toBe(200)
    const body = await bodyOf<{ devices?: Row[]; desktops?: Row[] }>(res)
    return (body.devices ?? body.desktops ?? []).find((d) => d.id === deviceId)
  }

  it('is open on every owner row while the room is, on /v2/me, /v2/me/devices and /v2/me/desktops', async () => {
    const owner = await world.host('state')
    const vm = await world.sandboxOf(owner)
    expect((await world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [{ id: 'w', name: 'main' }] }, bearer(vm.token))).status).toBe(204)
    for (const p of ['/v2/me', '/v2/me/devices']) expect((await rowOn(p, owner, vm.deviceId))?.sandbox?.roomState).toBe('open')
    // A desktop row names its device by deviceId, not id; the route answers a bare array.
    const desks = await bodyOf<{ deviceId: string; sandbox?: { roomState?: string } }[]>(
      await world.call('GET', '/v2/me/desktops', undefined, bearer(owner.token))
    )
    expect(desks.find((d) => d.deviceId === vm.deviceId)?.sandbox?.roomState).toBe('open')
  })

  it('says ended in place once the last device’s order ends, and stays ended after a restart', async () => {
    const user = await world.host('inplace')
    const placed = await bodyOf<SandboxOrder>(await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token)))
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'starting' }, bearer(provider.token))).status).toBe(200)
    const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token)))
    const vm = await world.joined(user, code.code, device('desktop', 'Left VM'))
    // The owner revokes their own last Mac (allowed for the current device), so the VM is alone on the account.
    expect((await world.call('DELETE', `/v2/me/devices/${user.deviceId}`, { current: PASSWORD }, bearer(user.token))).status).toBe(204)
    // Then the order fails, and the settle cannot take the last device off: the VM is ended IN PLACE,
    // its row kept and revoked, and that row must say the room is over.
    expect((await world.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'failed' }, bearer(provider.token))).status).toBe(200)
    // The in-place end revoked the row's sessions with it, so the row is read where the app's next boot reads it.
    const row = world.v2.accounts.get(user.username)?.devices.find((d) => d.id === vm.deviceId)
    expect(row?.sandbox?.roomState).toBe('ended')
    expect(row?.sandbox?.roomId).toBe(world.v2.rooms.forDevice(vm.deviceId)?.id)
    // And after a restart: the same row, the same word, never open again.
    const reloaded = world.reload()
    expect(reloaded.rooms.forDevice(vm.deviceId)?.state).toBe('ended')
    expect(reloaded.accounts.get(user.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.roomState).toBe('ended')
  })
})

describe('a delayed save never resurrects a removed directory', () => {
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  it('drops the pending save silently when the base directory is gone before the timer fires', async () => {
    const base = dir()
    const store = new RoomStore(base)
    store.open({ deviceId: uuid(1), account: 'owner', guests: [], endsAt: 0 })
    // Written at once (idle); the next change inside the window waits for the timer.
    store.change(uuid(1), { guests: ['ana'] })
    expect(store.pending()).toBe(true)
    rmSync(base, { recursive: true, force: true })
    await sleep(400)
    expect(existsSync(base)).toBe(false)
    expect(store.pending()).toBe(false)
    // A flush or close on a removed directory is as quiet.
    store.change(uuid(1), { guests: ['bo'] })
    expect(() => store.close()).not.toThrow()
    expect(existsSync(base)).toBe(false)
  })

  it('the timer does not hold the process open, and close() flushes and clears it', () => {
    const base = dir()
    try {
      const store = new RoomStore(base)
      store.open({ deviceId: uuid(2), account: 'owner', guests: [], endsAt: 0 })
      store.change(uuid(2), { guests: ['ana'] })
      expect(store.pending()).toBe(true)
      expect(store.holdsProcess()).toBe(false)
      store.close()
      expect(store.pending()).toBe(false)
      expect(new RoomStore(base).forDevice(uuid(2))?.guests).toEqual(['ana'])
      // Closed is closed: a later change is held in memory and written by nothing.
      const writes = store.writes()
      store.change(uuid(2), { guests: ['bo'] })
      expect(store.writes()).toBe(writes)
      expect(store.pending()).toBe(false)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('a registry closing cleanly flushes its rooms', async () => {
    const other = await cloudWorld()
    const base = other.dir
    const owner = await other.host('cls')
    const vm = await other.sandboxOf(owner)
    expect((await other.call('GET', '/v2/me/rooms', undefined, bearer(owner.token))).status).toBe(200)
    const ana = await other.host('ana')
    const id = other.v2.rooms.forDevice(vm.deviceId)?.id ?? ''
    expect((await other.call('PUT', `/v2/rooms/${id}/members`, { usernames: [ana.username] }, bearer(owner.token))).status).toBe(200)
    const store = other.v2.rooms.store
    const onDisk = (): string => readFileSync(path.join(base, ROOMS_FILE), 'utf8')
    store.change(vm.deviceId, { workspace: 'flushed-at-close' })
    await other.close()
    expect(store.pending()).toBe(false)
    // The world removes its directory on close; what matters is no timer is left to write after it.
    if (existsSync(base)) expect(onDisk()).toContain('flushed-at-close')
  })
})

describe('a deleted account is in no room, and in no rooms file', () => {
  const remove = (who: Signed): Promise<Response> =>
    world.call('DELETE', '/v2/me', { current: PASSWORD, confirm: who.username }, bearer(who.token))
  const filed = (): string => readFileSync(path.join(world.dir, ROOMS_FILE), 'utf8')

  it('a member that owned the room: gone from it and from the file at once, the room back with its account', async () => {
    const owner = await world.host('keep')
    const vm = await world.sandboxOf(owner)
    expect((await world.call('GET', '/v2/me/rooms', undefined, bearer(owner.token))).status).toBe(200)
    const id = world.v2.rooms.forDevice(vm.deviceId)?.id ?? ''
    const ana = await world.host('gonemember')
    const bo = await world.host('stays')
    expect((await world.call('PUT', `/v2/rooms/${id}/members`, { usernames: [ana.username, bo.username] }, bearer(owner.token))).status).toBe(200)
    expect((await world.call('PUT', `/v2/rooms/${id}/owner`, { username: ana.username }, bearer(owner.token))).status).toBe(200)
    expect((await remove(ana)).status).toBe(204)
    expect(world.v2.rooms.forDevice(vm.deviceId)).toMatchObject({ owner: owner.username, guests: [bo.username], state: 'open' })
    expect(filed()).not.toContain(ana.username)
  })

  it('the sandbox’s account: its rooms are forgotten, by the store, the file and every member', async () => {
    const owner = await world.host('gonehost')
    const vm = await world.sandboxOf(owner)
    expect((await world.call('GET', '/v2/me/rooms', undefined, bearer(owner.token))).status).toBe(200)
    const id = world.v2.rooms.forDevice(vm.deviceId)?.id ?? ''
    const ana = await world.host('ana')
    expect((await world.call('PUT', `/v2/rooms/${id}/members`, { usernames: [ana.username] }, bearer(owner.token))).status).toBe(200)
    expect((await remove(owner)).status).toBe(204)
    expect(world.v2.rooms.forDevice(vm.deviceId)).toBeNull()
    expect(filed()).not.toContain(owner.username)
    const listed = await bodyOf<{ rooms: { id: string }[] }>(await world.call('GET', '/v2/me/rooms', undefined, bearer(ana.token)))
    expect(listed.rooms.some((r) => r.id === id)).toBe(false)
  })
})
