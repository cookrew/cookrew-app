import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, type V2Identity } from '../registry/src/v2-routes'
import { V2Accounts, V2_FILE } from '../registry/src/v2-accounts'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { ROOM_ENDED_KEEP_MS, RoomStore, roomIdFor } from '../registry/src/v2-rooms'
import type { SandboxOrder } from '../src/shared/cloud'
import { parseRoomViews, type RoomMember, type RoomView } from '../src/shared/rooms'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, provedSession, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * A ROOM'S LIFE (src/shared/rooms.ts), as the registry keeps it by itself.
 *
 * The routes a person drives (members, owner, leave) have their own suite;
 * here is what happens with nobody asking: a room is made when a sandbox joins
 * (hosted) or is first shared into (own), today's guest lists become rooms as
 * an older file is read, ids are the same on every read, and a room ends with
 * its sandbox — revoked, torn down, or its order over — keeping its members
 * for the record. An account that goes is taken out of every room.
 *
 * Observed through GET /v2/me/rooms (the contract's one read) wherever the
 * answer is the person's; `v2.rooms.forDevice` (registry/src/v2-rooms.ts) only
 * where WHEN a room is made matters, since that GET makes a sandbox's room too.
 */

// ── harness ────────────────────────────────────────────────────────────────

interface Served {
  origin: string
  close: () => Promise<void>
}

/** A registry over a data directory that already exists: what a restart, or a first boot on an older file, reads. */
async function serve(v2: V2Identity, dir: string): Promise<Served> {
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}

const roomsAt = async (origin: string, who: Signed): Promise<RoomView[]> => {
  const res = await fetch(`${origin}/v2/me/rooms`, { headers: bearer(who.token) })
  expect(res.status, `rooms of ${who.username}`).toBe(200)
  const rooms = parseRoomViews(await res.json())
  expect(rooms, 'a body parseRoomViews reads').not.toBeNull()
  return rooms ?? []
}

const roomOn = (rooms: readonly RoomView[], deviceId: string): RoomView | undefined => rooms.find((r) => r.deviceId === deviceId)

const byName = (members: readonly RoomMember[]): RoomMember[] => [...members].sort((a, b) => a.username.localeCompare(b.username))
const byId = (rooms: readonly RoomView[]): RoomView[] => [...rooms].sort((a, b) => a.id.localeCompare(b.id))

/** The owner first, as the sandbox's account; then every member as a member. */
const expectMembers = (room: RoomView | undefined, owner: string, members: readonly string[]): void => {
  expect(room, 'the room').toBeDefined()
  expect(byName(room?.members ?? [])).toEqual(
    byName([{ username: owner, role: 'owner' }, ...members.map((username) => ({ username, role: 'member' as const }))])
  )
}

// ── an older file: today's guest lists, written before rooms ───────────────

/** Fields an account file held at 2b247f77. Anything else a newer store writes is stripped, so the fixture is truly older. */
const ACCOUNT_KEYS = ['username', 'password', 'passwordless', 'links', 'email', 'displayName', 'avatar', 'skin', 'claimedAt', 'devices', 'desktops', 'sessions', 'recovery', 'revoked', 'setupPending']
const DEVICE_KEYS = ['id', 'kind', 'name', 'jwk', 'addedAt', 'lastSeenAt', 'machine', 'phonePassAt', 'phonePending', 'sandbox']
const SANDBOX_KEYS = ['by', 'at', 'guests', 'hostedBy']
const DESKTOP_KEYS = ['deviceId', 'name', 'workspaces', 'doors', 'reach', 'nodes', 'profile', 'appVersion', 'updatedAt']

const pick = (raw: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(raw).filter(([k]) => keys.includes(k)))

function legacyAccount(raw: Record<string, unknown>, extraGuests: Record<string, string[]>): Record<string, unknown> {
  const devices = (raw.devices as Record<string, unknown>[]).map((d) => {
    const plain = pick(d, DEVICE_KEYS)
    if (d.sandbox === undefined) return plain
    const mark = pick(d.sandbox as Record<string, unknown>, SANDBOX_KEYS)
    const extra = extraGuests[d.id as string] ?? []
    const guests = [...((mark.guests as string[] | undefined) ?? []), ...extra]
    return { ...plain, sandbox: guests.length === 0 ? mark : { ...mark, guests } }
  })
  const desktops = (raw.desktops as Record<string, unknown>[]).map((d) => pick(d, DESKTOP_KEYS))
  return { ...pick(raw, ACCOUNT_KEYS), devices, desktops }
}

interface Legacy {
  /** The account file alone, as it would sit on disk before rooms. */
  file: string
  owner: string
  ownerDesk: string
  ana: string
  bo: string
  /** A sandbox with two guests. */
  vm: string
  /** A sandbox nobody is a guest of, which a workspace was shared into. */
  shared: string
  /** A second Mac of the owner: no sandbox, so no room. */
  plain: string
}

async function legacyFile(): Promise<Legacy> {
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-rooms-legacy-src-'))
  try {
    const setup = new V2Accounts(dir)
    const ownerDesk = device('desktop', 'Studio')
    const plain = device('desktop', 'Laptop')
    const vm = device('desktop', 'Room VM')
    const shared = device('desktop', 'Shared VM')
    for (const [username, first] of [['legacy-host', ownerDesk], ['legacy-ana', device()], ['legacy-bo', device()]] as const) {
      expect((await setup.create({ username, password: PASSWORD, device: first })).ok, username).toBe(true)
    }
    expect(setup.attachDevice('legacy-host', plain).ok).toBe(true)
    expect(setup.attachDevice('legacy-host', vm, { sandboxBy: ownerDesk.id }).ok).toBe(true)
    expect(setup.attachDevice('legacy-host', shared, { sandboxBy: ownerDesk.id }).ok).toBe(true)
    expect(setup.setSandboxGuests('legacy-host', vm.id, ['legacy-ana', 'legacy-bo']).ok).toBe(true)
    expect(setup.putDesktop('legacy-host', shared.id, { name: 'Shared VM', workspaces: [{ id: 'w-main', name: 'main' }] }).ok).toBe(true)
    expect(setup.putDesktop('legacy-host', plain.id, { name: 'Laptop', workspaces: [{ id: 'w-own', name: 'own' }] }).ok).toBe(true)
    const held = JSON.parse(readFileSync(path.join(dir, V2_FILE), 'utf8')) as { accounts: Record<string, unknown>[] }
    // A name on a guest list whose account was deleted long ago: no member of anything.
    const extra = { [vm.id]: ['legacy-ghost'] }
    const file = JSON.stringify({ version: 2, accounts: held.accounts.map((a) => legacyAccount(a, extra)) })
    return { file, owner: 'legacy-host', ownerDesk: ownerDesk.id, ana: 'legacy-ana', bo: 'legacy-bo', vm: vm.id, shared: shared.id, plain: plain.id }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

interface Booted {
  dir: string
  v2: V2Identity
  served: Served
  as: (username: string, deviceId: string) => Signed
  close: () => Promise<void>
}

/** A data directory holding nothing but `file` (no rooms of any kind), and a registry booted on it. */
async function bootOn(file: string, dir = mkdtempSync(path.join(tmpdir(), 'v2-rooms-legacy-'))): Promise<Booted> {
  for (const entry of readdirSync(dir)) if (entry !== V2_FILE) rmSync(path.join(dir, entry), { recursive: true, force: true })
  writeFileSync(path.join(dir, V2_FILE), file, { mode: 0o600 })
  return bootDir(dir)
}

async function bootDir(dir: string): Promise<Booted> {
  const v2 = createV2(dir, { secondStep: 'legacy', limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 } })
  const served = await serve(v2, dir)
  return {
    dir,
    v2,
    served,
    as: (username, deviceId) => provedSession(v2, username, deviceId),
    close: served.close
  }
}

/** The first device of an account, as the file holds it. */
const firstDevice = (v2: V2Identity, username: string): string => v2.accounts.get(username)?.devices[0]?.id ?? ''

describe('an older file: today’s guest lists become rooms as it is read', () => {
  let legacy: Legacy
  let booted: Booted
  beforeAll(async () => {
    legacy = await legacyFile()
    booted = await bootOn(legacy.file)
  })
  afterAll(async () => {
    await booted.close()
    rmSync(booted.dir, { recursive: true, force: true })
  })

  it('the boot itself migrates a sandbox with guests, before anyone reads; one without guests waits', () => {
    // Asked of the store before any GET /v2/me/rooms, which would make a room of its own.
    const stored = booted.v2.rooms.forDevice(legacy.vm)
    expect(stored).toMatchObject({ id: roomIdFor(legacy.vm), deviceId: legacy.vm, account: legacy.owner, owner: legacy.owner, state: 'open' })
    expect([...(stored?.guests ?? [])].sort()).toEqual([legacy.ana, legacy.bo])
    expect(booted.v2.rooms.forDevice(legacy.shared)).toBeNull()
    expect(booted.v2.rooms.forDevice(legacy.plain)).toBeNull()
  })

  it('a sandbox with guests is a room: the account its owner, each guest a member', async () => {
    const owner = booted.as(legacy.owner, legacy.ownerDesk)
    const room = roomOn(await roomsAt(booted.served.origin, owner), legacy.vm)
    expect(room).toMatchObject({ deviceId: legacy.vm, account: legacy.owner, owner: legacy.owner, state: 'open', lastMessageAt: 0 })
    expectMembers(room, legacy.owner, [legacy.ana, legacy.bo])
    // The migrated room is on the row too, so the sandbox reads it where it reads its guests.
    const mark = booted.v2.accounts.get(legacy.owner)?.devices.find((d) => d.id === legacy.vm)?.sandbox
    expect(mark).toMatchObject({ roomId: room?.id, roomOwner: legacy.owner, roomState: 'open' })
  })

  it('a guest sees the same room from their side, under the same id', async () => {
    const owner = booted.as(legacy.owner, legacy.ownerDesk)
    const mine = roomOn(await roomsAt(booted.served.origin, owner), legacy.vm)
    for (const guest of [legacy.ana, legacy.bo]) {
      const theirs = roomOn(await roomsAt(booted.served.origin, booted.as(guest, firstDevice(booted.v2, guest))), legacy.vm)
      expect(theirs, guest).toEqual(mine)
    }
  })

  it('a name on a guest list nobody holds is no member', async () => {
    const owner = booted.as(legacy.owner, legacy.ownerDesk)
    const room = roomOn(await roomsAt(booted.served.origin, owner), legacy.vm)
    expect(room?.members.map((m) => m.username)).not.toContain('legacy-ghost')
  })

  it('a sandbox without guests is a room of its owner alone once the account reads its rooms, named for its workspace', async () => {
    const owner = booted.as(legacy.owner, legacy.ownerDesk)
    const room = roomOn(await roomsAt(booted.served.origin, owner), legacy.shared)
    expect(room).toMatchObject({ deviceId: legacy.shared, account: legacy.owner, owner: legacy.owner, workspace: 'main', state: 'open' })
    expectMembers(room, legacy.owner, [])
  })

  it('a Mac that is no sandbox is no room, whatever it shares', async () => {
    const owner = booted.as(legacy.owner, legacy.ownerDesk)
    const rooms = await roomsAt(booted.served.origin, owner)
    expect(roomOn(rooms, legacy.plain)).toBeUndefined()
    expect(roomOn(rooms, legacy.ownerDesk)).toBeUndefined()
    expect(rooms.map((r) => r.deviceId).sort()).toEqual([legacy.vm, legacy.shared].sort())
    expect(booted.v2.rooms.forDevice(legacy.plain)).toBeNull()
  })
})

describe('roomIdFor', () => {
  it('is 22 characters of base64url, the same for the same device, apart for another', () => {
    const one = device().id
    const two = device().id
    expect(roomIdFor(one)).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(roomIdFor(one)).toBe(roomIdFor(one))
    expect(roomIdFor(two)).not.toBe(roomIdFor(one))
  })
})

describe('room ids are the file’s, not the boot’s', () => {
  it('two registries reading the same older file name a migrated room alike: roomIdFor its device', async () => {
    const legacy = await legacyFile()
    const one = await bootOn(legacy.file)
    const two = await bootOn(legacy.file)
    try {
      const a = roomOn(await roomsAt(one.served.origin, one.as(legacy.owner, legacy.ownerDesk)), legacy.vm)
      const b = roomOn(await roomsAt(two.served.origin, two.as(legacy.owner, legacy.ownerDesk)), legacy.vm)
      expect(a?.id).toBe(roomIdFor(legacy.vm))
      expect(b).toEqual(a)
      // One id per sandbox, and none of them shared.
      const all = await roomsAt(one.served.origin, one.as(legacy.owner, legacy.ownerDesk))
      expect(new Set(all.map((r) => r.id)).size).toBe(all.length)
    } finally {
      for (const booted of [one, two]) {
        await booted.close()
        rmSync(booted.dir, { recursive: true, force: true })
      }
    }
  })

  it('a migrated file read again keeps the same rooms, and migrates nothing twice', async () => {
    const legacy = await legacyFile()
    const first = await bootOn(legacy.file)
    const dir = first.dir
    try {
      const before = byId(await roomsAt(first.served.origin, first.as(legacy.owner, legacy.ownerDesk)))
      await first.close()
      const again = await bootDir(dir)
      try {
        const after = byId(await roomsAt(again.served.origin, again.as(legacy.owner, legacy.ownerDesk)))
        expect(after).toEqual(before)
        const guestSide = roomOn(await roomsAt(again.served.origin, again.as(legacy.ana, firstDevice(again.v2, legacy.ana))), legacy.vm)
        expect(guestSide?.id).toBe(roomOn(before, legacy.vm)?.id)
      } finally {
        await again.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// ── rooms on a live registry: own sandboxes and hosted ones ────────────────

let world: CloudWorld
let provider: Signed
beforeAll(async () => {
  world = await cloudWorld({ cloud: { officialCapacity: 64 } })
  provider = await world.provider()
  expect((await world.offer(provider, fullOffer(64))).status).toBe(200)
})
afterAll(async () => {
  await world.close()
  forgetGrantRests()
})

const rooms = (who: Signed): Promise<RoomView[]> => roomsAt(world.origin, who)
const move = (id: string, state: string): Promise<Response> =>
  world.call('POST', `/v2/provider/orders/${id}/state`, { state }, bearer(provider.token))
const share = (vm: Signed, name: string, id = `w-${name}`): Promise<Response> =>
  world.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [{ id, name }] }, bearer(vm.token))
const putMembers = (who: Signed, roomId: string, usernames: string[]): Promise<Response> =>
  world.call('PUT', `/v2/rooms/${roomId}/members`, { usernames }, bearer(who.token))

/** A Cookrew Cloud order taken, its VM joined: the user, the order and the VM's session. */
async function hosted(): Promise<{ user: Signed; placed: SandboxOrder; vm: Signed }> {
  const user = await world.host()
  const res = await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))
  expect(res.status).toBe(201)
  const placed = await bodyOf<SandboxOrder>(res)
  expect((await move(placed.id, 'starting')).status).toBe(200)
  const code = await bodyOf<{ code: string }>(await world.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(provider.token)))
  const vm = await world.joined(user, code.code, device('desktop', 'Hosted VM'))
  return { user, placed, vm }
}

/** A room with one member in it, by the owner's own route: the setting every ending below starts from. */
async function withMember(owner: Signed, vmId: string): Promise<{ room: RoomView; member: Signed }> {
  const room = roomOn(await rooms(owner), vmId)
  expect(room, 'a room to put a member in').toBeDefined()
  const member = await world.host('mem')
  expect((await putMembers(owner, room?.id ?? '', [member.username])).status).toBe(200)
  const after = roomOn(await rooms(owner), vmId)
  expectMembers(after, owner.username, [member.username])
  return { room: after as RoomView, member }
}

const expectEnded = async (owner: Signed, member: Signed, before: RoomView): Promise<void> => {
  const mine = roomOn(await rooms(owner), before.deviceId)
  expect(mine).toMatchObject({ id: before.id, state: 'ended', owner: before.owner })
  // Members kept for the record.
  expect(byName(mine?.members ?? [])).toEqual(byName(before.members))
  expect(roomOn(await rooms(member), before.deviceId)).toMatchObject({ id: before.id, state: 'ended' })
}

describe('a room is made by the registry, once per sandbox', () => {
  it('a hosted VM’s join makes its room: the ordering account owns it, and it ends when the order does', async () => {
    const { user, placed, vm } = await hosted()
    // Made by the join itself, before anyone reads rooms.
    expect(world.v2.rooms.forDevice(vm.deviceId)).toMatchObject({ deviceId: vm.deviceId, account: user.username, owner: user.username, state: 'open' })
    const room = roomOn(await rooms(user), vm.deviceId)
    expect(room).toMatchObject({
      deviceId: vm.deviceId,
      account: user.username,
      owner: user.username,
      state: 'open',
      createdAt: world.clock.now,
      endsAt: placed.endsAt,
      lastMessageAt: 0
    })
    expectMembers(room, user.username, [])
    expect(room?.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  })

  it('an own sandbox has no room until a workspace is shared in, or its account reads its rooms; then one, of the owner alone', async () => {
    const owner = await world.host()
    const vm = await world.sandboxOf(owner)
    expect(world.v2.rooms.forDevice(vm.deviceId)).toBeNull()
    expect((await share(vm, 'main')).status).toBe(204)
    // The desktop record a share leaves is the first share as the registry sees it: the room is made then.
    expect(world.v2.rooms.forDevice(vm.deviceId)).toMatchObject({ owner: owner.username, workspace: 'main' })
    const unshared = await world.sandboxOf(owner)
    expect(world.v2.rooms.forDevice(unshared.deviceId)).toBeNull()
    expect(roomOn(await rooms(owner), unshared.deviceId)).toMatchObject({ owner: owner.username, state: 'open' })
    const room = roomOn(await rooms(owner), vm.deviceId)
    expect(room).toMatchObject({ deviceId: vm.deviceId, account: owner.username, owner: owner.username, workspace: 'main', state: 'open' })
    expectMembers(room, owner.username, [])
    // Read again, and by the sandbox itself: still that one room.
    expect((await rooms(owner)).filter((r) => r.deviceId === vm.deviceId).map((r) => r.id)).toEqual([room?.id])
    expect((await rooms(vm)).filter((r) => r.deviceId === vm.deviceId).map((r) => r.id)).toEqual([room?.id])
  })

  it('the old guests route on a sandbox with no room makes one, its guests the members', async () => {
    const owner = await world.host()
    const vm = await world.sandboxOf(owner)
    const ana = await world.host('ana')
    expect(world.v2.rooms.forDevice(vm.deviceId)).toBeNull()
    expect((await world.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [ana.username] }, bearer(owner.token))).status).toBe(200)
    expect(world.v2.rooms.forDevice(vm.deviceId)).toMatchObject({ owner: owner.username, guests: [ana.username], state: 'open' })
    expectMembers(roomOn(await rooms(ana), vm.deviceId), owner.username, [ana.username])
  })

  it('the shared folder changes: the same room and members, the name follows', async () => {
    const { user, vm } = await hosted()
    expect((await share(vm, 'main')).status).toBe(204)
    const { room, member } = await withMember(user, vm.deviceId)
    expect(room.workspace).toBe('main')
    expect((await share(vm, 'second')).status).toBe(204)
    const mine = (await rooms(user)).filter((r) => r.deviceId === vm.deviceId)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ id: room.id, workspace: 'second', createdAt: room.createdAt })
    expectMembers(mine[0], user.username, [member.username])
  })

  it('the room is the same after a restart', async () => {
    const other = await cloudWorld()
    try {
      const official = await other.provider()
      expect((await other.offer(official, fullOffer(4))).status).toBe(200)
      const owner = await other.host()
      const vm = await other.sandboxOf(owner)
      const filed = await other.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [{ id: 'w', name: 'main' }] }, bearer(vm.token))
      expect(filed.status).toBe(204)
      const before = roomOn(await roomsAt(other.origin, owner), vm.deviceId)
      expect(before).toBeDefined()
      const reloaded = other.reload()
      const served = await serve(reloaded, other.dir)
      try {
        const after = roomOn(await roomsAt(served.origin, provedSession(reloaded, owner.username, owner.deviceId)), vm.deviceId)
        expect(after).toEqual(before)
      } finally {
        await served.close()
      }
    } finally {
      await other.close()
    }
  })
})

describe('a room ends with its sandbox, members kept for the record', () => {
  it('the hosted VM revoked in Devices', async () => {
    const { user, vm } = await hosted()
    const { room, member } = await withMember(user, vm.deviceId)
    expect((await world.call('DELETE', `/v2/me/devices/${vm.deviceId}`, { current: PASSWORD }, bearer(user.token))).status).toBe(204)
    await expectEnded(user, member, room)
  })

  it('an own sandbox torn down by its host', async () => {
    const owner = await world.host()
    const vm = await world.sandboxOf(owner)
    expect((await share(vm, 'main')).status).toBe(204)
    const { room, member } = await withMember(owner, vm.deviceId)
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    await expectEnded(owner, member, room)
  })

  it('its order ended by the user and the provider, and nothing more may change', async () => {
    const { user, placed, vm } = await hosted()
    const { room, member } = await withMember(user, vm.deviceId)
    expect((await world.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(user.token))).status).toBe(202)
    expect((await move(placed.id, 'ended')).status).toBe(200)
    await expectEnded(user, member, room)
    const late = await putMembers(user, room.id, [])
    expect(late.status).toBe(409)
    expect(await errorOf(late)).toBe('room_ended')
  })

  it('a VM ended in place on the account (the last one), after its order, and a restart keeps it ended', async () => {
    const other = await cloudWorld()
    try {
      const official = await other.provider()
      expect((await other.offer(official, fullOffer(4))).status).toBe(200)
      const user = await other.host()
      const placed = await bodyOf<SandboxOrder>(await other.call('POST', '/v2/me/cloud-sandboxes', { provider: official.deviceId }, bearer(user.token)))
      expect((await other.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'starting' }, bearer(official.token))).status).toBe(200)
      const code = await bodyOf<{ code: string }>(await other.call('POST', `/v2/provider/orders/${placed.id}/join-code`, {}, bearer(official.token)))
      const vm = await other.joined(user, code.code, device('desktop', 'Only VM'))
      const member = await other.host('mem')
      const room = roomOn(await roomsAt(other.origin, user), vm.deviceId)
      expect(room).toBeDefined()
      expect((await other.call('PUT', `/v2/rooms/${room?.id ?? ''}/members`, { usernames: [member.username] }, bearer(user.token))).status).toBe(200)
      // The VM ends with its order: the room ends, its row's guests go, and nobody is let in through it any more.
      expect((await other.call('DELETE', `/v2/me/cloud-sandboxes/${placed.id}`, undefined, bearer(user.token))).status).toBe(202)
      expect((await other.call('POST', `/v2/provider/orders/${placed.id}/state`, { state: 'ended' }, bearer(official.token))).status).toBe(200)
      expect(roomOn(await roomsAt(other.origin, member), vm.deviceId)).toMatchObject({ id: room?.id, state: 'ended' })
      expect((await other.call('POST', '/v2/guest-pass', { owner: user.username, deviceId: vm.deviceId }, bearer(member.token))).status).toBe(403)
      // A restart reads the same: an ended room stays ended, and no open one comes back.
      const reloaded = other.reload()
      const served = await serve(reloaded, other.dir)
      try {
        const after = roomOn(await roomsAt(served.origin, provedSession(reloaded, user.username, user.deviceId)), vm.deviceId)
        expect(after).toMatchObject({ id: room?.id, state: 'ended' })
        const late = await fetch(`${served.origin}/v2/rooms/${room?.id ?? ''}/members`, {
          method: 'PUT',
          headers: { ...bearer(provedSession(reloaded, user.username, user.deviceId).token), 'content-type': 'application/json' },
          body: JSON.stringify({ usernames: [] })
        })
        expect(late.status).toBe(409)
        expect(await errorOf(late)).toBe('room_ended')
      } finally {
        await served.close()
      }
    } finally {
      await other.close()
    }
  })

  it('a dead device’s room is never read back open, even with its row still present and its order over', async () => {
    // What a crash between the order's settle and the room's end leaves: an open room on a row whose device is revoked.
    const other = await cloudWorld()
    try {
      const owner = await other.host()
      const vm = await other.sandboxOf(owner)
      const ana = await other.host('ana')
      expect((await other.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [ana.username] }, bearer(owner.token))).status).toBe(200)
      const room = other.v2.rooms.forDevice(vm.deviceId)
      expect(room).toMatchObject({ state: 'open', guests: [ana.username] })
      // The row is marked ended in place, as removeHostedSandbox's last-device branch leaves it.
      const account = other.v2.accounts.get(owner.username)
      expect(account).not.toBeNull()
      other.v2.accounts.amend(owner.username, (held) => ({
        ...held,
        revoked: [...(held.revoked ?? []), { id: vm.deviceId, at: other.clock.now }]
      }))
      const reloaded = other.reload()
      expect(reloaded.rooms.forDevice(vm.deviceId)).toMatchObject({ state: 'ended' })
      expect(reloaded.accounts.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.guests ?? []).toEqual([])
    } finally {
      await other.close()
    }
  })

  it('its order failed at the provider', async () => {
    const { user, placed, vm } = await hosted()
    const { room, member } = await withMember(user, vm.deviceId)
    expect((await move(placed.id, 'failed')).status).toBe(200)
    await expectEnded(user, member, room)
  })

  it('an ended room reads ended after a restart', async () => {
    const other = await cloudWorld()
    try {
      const owner = await other.host()
      const vm = await other.sandboxOf(owner)
      expect((await other.call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [{ id: 'w', name: 'main' }] }, bearer(vm.token))).status).toBe(204)
      expect(roomOn(await roomsAt(other.origin, owner), vm.deviceId)?.state).toBe('open')
      expect((await other.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
      const before = roomOn(await roomsAt(other.origin, owner), vm.deviceId)
      expect(before?.state).toBe('ended')
      const reloaded = other.reload()
      const served = await serve(reloaded, other.dir)
      try {
        expect(roomOn(await roomsAt(served.origin, provedSession(reloaded, owner.username, owner.deviceId)), vm.deviceId)).toEqual(before)
      } finally {
        await served.close()
      }
    } finally {
      await other.close()
    }
  })
})

describe('an ended room is kept for the record, then forgotten', () => {
  it('is read back for ROOM_ENDED_KEEP_MS after it ended, and not after', async () => {
    expect(ROOM_ENDED_KEEP_MS).toBe(30 * 24 * 60 * 60 * 1000)
    const other = await cloudWorld()
    try {
      const owner = await other.host()
      const vm = await other.sandboxOf(owner)
      expect((await roomsAt(other.origin, owner)).some((r) => r.deviceId === vm.deviceId)).toBe(true)
      expect((await other.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
      const endedAt = other.clock.now
      expect(other.v2.rooms.forDevice(vm.deviceId)).toMatchObject({ state: 'ended', endedAt })
      const kept = new RoomStore(other.dir, () => endedAt + ROOM_ENDED_KEEP_MS - 1)
      expect(kept.forDevice(vm.deviceId)?.state).toBe('ended')
      const later = new RoomStore(other.dir, () => endedAt + ROOM_ENDED_KEEP_MS + 1)
      expect(later.forDevice(vm.deviceId)).toBeNull()
    } finally {
      await other.close()
    }
  })
})

describe('an account that goes is taken out of every room', () => {
  const deleteAccount = (who: Signed): Promise<Response> =>
    world.call('DELETE', '/v2/me', { current: PASSWORD, confirm: who.username }, bearer(who.token))

  it('a member deleted is no member, here and after a restart', async () => {
    const { user, vm } = await hosted()
    const { room, member } = await withMember(user, vm.deviceId)
    const stays = await world.host('stay')
    expect((await putMembers(user, room.id, [member.username, stays.username])).status).toBe(200)
    expect((await deleteAccount(member)).status).toBe(204)
    const after = roomOn(await rooms(user), vm.deviceId)
    expectMembers(after, user.username, [stays.username])
    expect(roomOn(await rooms(stays), vm.deviceId)?.members.map((m) => m.username)).not.toContain(member.username)

    const reloaded = world.reload()
    const served = await serve(reloaded, world.dir)
    try {
      const reread = roomOn(await roomsAt(served.origin, provedSession(reloaded, user.username, user.deviceId)), vm.deviceId)
      expectMembers(reread, user.username, [stays.username])
    } finally {
      await served.close()
    }
  })

  it('a member the room was handed to, deleted, hands it back to the sandbox’s account', async () => {
    const { user, vm } = await hosted()
    const { room, member } = await withMember(user, vm.deviceId)
    expect((await world.call('PUT', `/v2/rooms/${room.id}/owner`, { username: member.username }, bearer(user.token))).status).toBe(200)
    expect(roomOn(await rooms(user), vm.deviceId)?.owner).toBe(member.username)
    expect((await deleteAccount(member)).status).toBe(204)
    const after = roomOn(await rooms(user), vm.deviceId)
    expect(after).toMatchObject({ id: room.id, owner: user.username, state: 'open' })
    expectMembers(after, user.username, [])
  })

  it('the sandbox’s account deleted: its room is forgotten (its record names the account), and no member is left in it', async () => {
    const { user, vm } = await hosted()
    const { member } = await withMember(user, vm.deviceId)
    expect((await deleteAccount(user)).status).toBe(204)
    expect(world.v2.rooms.forDevice(vm.deviceId)).toBeNull()
    const left = (await rooms(member)).filter((r) => r.deviceId === vm.deviceId && r.state === 'open')
    expect(left).toEqual([])
  })
})

describe('the sandbox’s own row names who manages its room (roomOwner)', () => {
  type Row = { id: string; sandbox?: { roomOwner?: string } }
  const rowOf = async (who: Signed, deviceId: string): Promise<Row | undefined> => {
    const me = await bodyOf<{ devices: Row[] }>(await world.call('GET', '/v2/me', undefined, bearer(who.token)))
    return me.devices.find((d) => d.id === deviceId)
  }

  it('the account at first, the member it was handed to after, on the owner’s view and the VM’s own', async () => {
    const { user, vm } = await hosted()
    expect((await rowOf(user, vm.deviceId))?.sandbox?.roomOwner).toBe(user.username)
    expect((await rowOf(vm, vm.deviceId))?.sandbox?.roomOwner).toBe(user.username)
    const { room, member } = await withMember(user, vm.deviceId)
    expect((await world.call('PUT', `/v2/rooms/${room.id}/owner`, { username: member.username }, bearer(user.token))).status).toBe(200)
    expect((await rowOf(user, vm.deviceId))?.sandbox?.roomOwner).toBe(member.username)
    expect((await rowOf(vm, vm.deviceId))?.sandbox?.roomOwner).toBe(member.username)
  })

  it('a sandbox with no room yet carries none', async () => {
    const owner = await world.host()
    const vm = await world.sandboxOf(owner)
    expect((await rowOf(owner, vm.deviceId))?.sandbox).toBeDefined()
    expect((await rowOf(owner, vm.deviceId))?.sandbox?.roomOwner).toBeUndefined()
  })
})
