import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { consoleMayAsk } from '../registry/src/console-scope'
import { parseRoomView, parseRoomViews, type RoomView } from '../src/shared/rooms'
import { bearer, bodyOf, cloudWorld, device, errorOf, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * ROOMS — THE FOUR ROUTES (src/shared/rooms.ts), every refusal, the limiter,
 * the console's allow-list, and what the door keeps reading (the sandbox's
 * row, the guest pass). The registry's own making and ending of rooms is
 * registry-v2-rooms-lifecycle.test.ts.
 */

let world: CloudWorld
beforeAll(async () => {
  world = await cloudWorld()
})
afterAll(async () => {
  await world.close()
})

const tick = (ms = 1000): void => {
  world.clock.now += ms
}

async function listOf(who: Signed): Promise<RoomView[]> {
  const res = await world.call('GET', '/v2/me/rooms', undefined, bearer(who.token))
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('no-store')
  const rooms = parseRoomViews(await res.json())
  expect(rooms).not.toBeNull()
  return rooms ?? []
}

/** An owner, a sandbox of theirs, and its room (made by the owner's first read). */
async function roomOf(prefix = 'ro'): Promise<{ owner: Signed; vm: Signed; room: RoomView }> {
  const owner = await world.host(prefix)
  const vm = await world.sandboxOf(owner)
  const room = (await listOf(owner)).find((r) => r.deviceId === vm.deviceId)
  expect(room).toBeDefined()
  return { owner, vm, room: room as RoomView }
}

const putMembers = (who: Signed, id: string, usernames: unknown): Promise<Response> =>
  world.call('PUT', `/v2/rooms/${id}/members`, { usernames }, bearer(who.token))
const putOwner = (who: Signed, id: string, username: unknown): Promise<Response> =>
  world.call('PUT', `/v2/rooms/${id}/owner`, { username }, bearer(who.token))
const leave = (who: Signed, id: string): Promise<Response> => world.call('DELETE', `/v2/rooms/${id}/members/me`, undefined, bearer(who.token))
const askPass = (who: Signed, owner: string, deviceId: string): Promise<Response> =>
  world.call('POST', '/v2/guest-pass', { owner, deviceId }, bearer(who.token))

async function viewOf(res: Response): Promise<RoomView> {
  expect(res.status).toBe(200)
  const view = parseRoomView(await res.json())
  expect(view).not.toBeNull()
  return view as RoomView
}

const names = (room: RoomView): string[] => room.members.map((m) => m.username)
const roleOf = (room: RoomView, username: string): string | undefined => room.members.find((m) => m.username === username)?.role
const rowOf = (owner: Signed, deviceId: string) => world.v2.accounts.get(owner.username)?.devices.find((d) => d.id === deviceId)?.sandbox

/** A console session of an account: a browser device, its session marked as the console's. */
function consoleOf(username: string): Signed {
  const id = randomUUID()
  const page = { id, kind: 'browser', name: 'Console', jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') } }
  expect(world.v2.accounts.attachDevice(username, page).ok).toBe(true)
  const session = world.v2.accounts.startSession(username, id, { via: 'console' })
  if (session === null) throw new Error('no console session')
  return { username, deviceId: id, token: world.v2.tokens.mintSession(username, id, session.jti, undefined, 'console').token }
}

describe('GET /v2/me/rooms — the rooms an account hosts or is in', () => {
  it('lists a room for its owner and for a member alike, the account always first and a member', async () => {
    const { owner, vm, room } = await roomOf()
    expect(room).toMatchObject({ deviceId: vm.deviceId, account: owner.username, owner: owner.username, state: 'open', lastMessageAt: 0 })
    expect(room.id).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(room.members).toEqual([{ username: owner.username, role: 'owner' }])
    const ana = await world.host('ana')
    expect(await listOf(ana)).toEqual([])
    const put = await viewOf(await putMembers(owner, room.id, [ana.username]))
    const seen = (await listOf(ana)).find((r) => r.id === room.id)
    expect(seen).toEqual(put)
    expect(names(put)).toEqual([owner.username, ana.username])
    expect(roleOf(put, ana.username)).toBe('member')
    expect((await world.call('GET', '/v2/me/rooms')).status).toBe(401)
  })

  it('orders open rooms by newest activity, and ended rooms after them, still listed', async () => {
    const owner = await world.host('ord')
    const first = await world.sandboxOf(owner)
    const second = await world.sandboxOf(owner)
    const third = await world.sandboxOf(owner)
    tick()
    const made = await listOf(owner)
    const idOf = (vm: Signed): string => made.find((r) => r.deviceId === vm.deviceId)?.id ?? ''
    const ana = await world.host('ana')
    tick()
    expect((await putMembers(owner, idOf(first), [ana.username])).status).toBe(200)
    tick()
    expect((await putMembers(owner, idOf(second), [ana.username])).status).toBe(200)
    // A write that changes nothing is no activity.
    tick()
    expect((await putMembers(owner, idOf(third), [])).status).toBe(200)
    tick()
    expect((await world.call('DELETE', `/v2/me/sandboxes/${second.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    const rooms = await listOf(owner)
    expect(rooms.map((r) => r.deviceId)).toEqual([first.deviceId, third.deviceId, second.deviceId])
    expect(rooms.map((r) => r.state)).toEqual(['open', 'open', 'ended'])
  })
})

describe('PUT /v2/rooms/:id/members — the owner names who is in it', () => {
  it('replaces the members, normalised, keeps the account, and writes the row the door reads', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    const view = await viewOf(await putMembers(owner, room.id, [` ${ana.username.toUpperCase()} `, bo.username, ana.username, owner.username, '']))
    expect(names(view)).toEqual([owner.username, ana.username, bo.username])
    expect(rowOf(owner, vm.deviceId)).toMatchObject({ guests: [ana.username, bo.username], roomId: room.id, roomOwner: owner.username })
    // The guest gate keys on that row as before: a member gets a pass, and someone taken out gets none.
    expect((await askPass(bo, owner.username, vm.deviceId)).status).toBe(201)
    expect(names(await viewOf(await putMembers(owner, room.id, [ana.username])))).toEqual([owner.username, ana.username])
    const out = await askPass(bo, owner.username, vm.deviceId)
    expect(out.status).toBe(403)
    expect(await errorOf(out)).toBe('not_guest')
  })

  it('answers not_found alike for no such room, a stranger, and an id that is not one', async () => {
    const { room } = await roomOf()
    const stranger = await world.host('str')
    for (const [who, id] of [
      [stranger, room.id],
      [stranger, 'A'.repeat(22)],
      [stranger, 'short']
    ] as const) {
      const res = await putMembers(who, id, [])
      expect(res.status, id).toBe(404)
      expect(await errorOf(res)).toBe('not_found')
    }
  })

  it('refuses a member who is not the owner, and the sandbox itself', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    const res = await putMembers(ana, room.id, [])
    expect(res.status).toBe(403)
    expect(await bodyOf(res)).toMatchObject({ error: 'not_owner', message: expect.stringContaining('room') })
    const boxed = await putMembers(vm, room.id, [])
    expect(boxed.status).toBe(403)
    expect(await errorOf(boxed)).toBe('sandbox_device')
  })

  it('names usernames nobody holds, refuses a list that is not one and more than twenty, and changes nothing', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    const unknown = await putMembers(owner, room.id, [ana.username, 'nobody-here'])
    expect(unknown.status).toBe(400)
    expect(await bodyOf(unknown)).toMatchObject({ error: 'unknown_user', usernames: ['nobody-here'] })
    for (const bad of ['ana', [1], null, [{}], undefined]) {
      const res = await putMembers(owner, room.id, bad)
      expect(res.status, JSON.stringify(bad)).toBe(400)
      expect(await errorOf(res)).toBe('bad_members')
    }
    const full = await putMembers(owner, room.id, Array.from({ length: 21 }, (_, i) => `member-${i}`))
    expect(full.status).toBe(400)
    expect(await errorOf(full)).toBe('guest_full')
    expect(rowOf(owner, vm.deviceId)?.guests).toEqual([ana.username])
    expect(names((await listOf(owner)).find((r) => r.id === room.id) as RoomView)).toEqual([owner.username, ana.username])
  })

  it('answers guest_full, naming them, for people already in as many rooms as one may be', async () => {
    const busy = await world.host('busy')
    for (let i = 0; i < 8; i++) {
      const { owner, room } = await roomOf('rf')
      expect((await putMembers(owner, room.id, [busy.username])).status).toBe(200)
    }
    const { owner, room } = await roomOf('rf')
    const res = await putMembers(owner, room.id, [busy.username])
    expect(res.status).toBe(400)
    expect(await bodyOf(res)).toMatchObject({ error: 'guest_full', usernames: [busy.username] })
  })

  it('answers room_ended once the sandbox is gone, and the room keeps its members', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    for (const res of [await putMembers(owner, room.id, []), await putOwner(owner, room.id, ana.username), await leave(ana, room.id)]) {
      expect(res.status).toBe(409)
      expect(await errorOf(res)).toBe('room_ended')
    }
    const ended = (await listOf(ana)).find((r) => r.id === room.id)
    expect(ended).toMatchObject({ state: 'ended' })
    expect(names(ended as RoomView)).toEqual([owner.username, ana.username])
  })

  it('counts ten changes an hour per account, across all three, then 429 rate_limited', async () => {
    const { owner, room } = await roomOf('lim')
    for (let i = 0; i < 10; i++) expect((await putMembers(owner, room.id, [])).status, `change ${i + 1}`).toBe(200)
    const res = await putOwner(owner, room.id, owner.username)
    expect(res.status).toBe(429)
    expect(await errorOf(res)).toBe('rate_limited')
    expect(res.headers.get('retry-after')).toBe('3600')
    // Another account's hour is its own.
    const other = await roomOf('lim')
    expect((await putMembers(other.owner, other.room.id, [])).status).toBe(200)
    // An hour on, the account may change things again.
    tick(60 * 60 * 1000 + 1)
    expect((await putMembers(owner, room.id, [])).status).toBe(200)
  })
})

describe('PUT /v2/rooms/:id/owner — the room handed to a member', () => {
  it('only to a member, only by the owner; after it the old owner is a member and the new one chooses', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    const notMember = await putOwner(owner, room.id, bo.username)
    expect(notMember.status).toBe(400)
    expect(await errorOf(notMember)).toBe('not_member')
    const byMember = await putOwner(ana, room.id, ana.username)
    expect(byMember.status).toBe(403)
    expect(await errorOf(byMember)).toBe('not_owner')

    const handed = await viewOf(await putOwner(owner, room.id, ` ${ana.username.toUpperCase()} `))
    expect(handed.owner).toBe(ana.username)
    expect(roleOf(handed, ana.username)).toBe('owner')
    expect(roleOf(handed, owner.username)).toBe('member')
    expect(rowOf(owner, vm.deviceId)).toMatchObject({ roomOwner: ana.username, guests: [ana.username] })

    // The old owner changes nothing now, by the room route or the older guest route.
    const old = await putMembers(owner, room.id, [])
    expect(old.status).toBe(403)
    expect(await errorOf(old)).toBe('not_owner')
    const legacy = await world.call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames: [] }, bearer(owner.token))
    expect(legacy.status).toBe(403)
    expect(await errorOf(legacy)).toBe('not_owner')

    // The new owner chooses, and stays in whatever list they write.
    const chosen = await viewOf(await putMembers(ana, room.id, [bo.username]))
    expect(names(chosen)).toEqual([owner.username, ana.username, bo.username])
    expect(chosen.owner).toBe(ana.username)
    expect((await askPass(ana, owner.username, vm.deviceId)).status).toBe(201)
    // And may hand it back to the sandbox's account.
    const back = await viewOf(await putOwner(ana, room.id, owner.username))
    expect(back.owner).toBe(owner.username)
    expect(rowOf(owner, vm.deviceId)?.roomOwner).toBe(owner.username)
  })

  it('shows the owner on the sandbox’s own row, where the sandbox reads its guests', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    expect((await putMembers(owner, room.id, [ana.username])).status).toBe(200)
    expect((await putOwner(owner, room.id, ana.username)).status).toBe(200)
    type Row = { id: string; sandbox?: { guests?: string[]; roomId?: string; roomOwner?: string } }
    const me = await bodyOf<{ devices: Row[] }>(await world.call('GET', '/v2/me', undefined, bearer(vm.token)))
    expect(me.devices.find((d) => d.id === vm.deviceId)?.sandbox).toMatchObject({ guests: [ana.username], roomId: room.id, roomOwner: ana.username })
  })
})

describe('DELETE /v2/rooms/:id/members/me — a member leaves', () => {
  it('a member leaves and loses the pass; the owner and the sandbox’s account may not', async () => {
    const { owner, vm, room } = await roomOf()
    const ana = await world.host('ana')
    const bo = await world.host('bo')
    expect((await putMembers(owner, room.id, [ana.username, bo.username])).status).toBe(200)
    expect((await leave(bo, room.id)).status).toBe(204)
    expect((await listOf(bo)).some((r) => r.id === room.id)).toBe(false)
    expect((await askPass(bo, owner.username, vm.deviceId)).status).toBe(403)
    // Gone is gone: a second leave is a room they are not in.
    expect((await leave(bo, room.id)).status).toBe(404)

    const own = await leave(owner, room.id)
    expect(own.status).toBe(409)
    expect(await errorOf(own)).toBe('owner_must_transfer')
    expect((await putOwner(owner, room.id, ana.username)).status).toBe(200)
    const handedOn = await leave(ana, room.id)
    expect(handedOn.status).toBe(409)
    expect(await errorOf(handedOn)).toBe('owner_must_transfer')
    // The account that hosts it leaves by ending the sandbox, never by this route.
    const host = await leave(owner, room.id)
    expect(host.status).toBe(409)
    expect(await errorOf(host)).toBe('owner_must_transfer')
    const stranger = await world.host('str')
    expect((await leave(stranger, room.id)).status).toBe(404)
  })
})

describe('the console asks exactly these four', () => {
  const id = 'AbCdEfGhIjKlMnOpQrStUv'

  it('allows the four routes with a 22-character id, and none of their neighbours', () => {
    expect(id).toHaveLength(22)
    expect(consoleMayAsk('GET', '/v2/me/rooms')).toBe(true)
    expect(consoleMayAsk('PUT', `/v2/rooms/${id}/members`)).toBe(true)
    expect(consoleMayAsk('PUT', `/v2/rooms/${id}/owner`)).toBe(true)
    expect(consoleMayAsk('DELETE', `/v2/rooms/${id}/members/me`)).toBe(true)
    for (const [method, p] of [
      ['GET', '/v2/rooms'],
      ['GET', `/v2/rooms/${id}`],
      ['PUT', '/v2/me/rooms'],
      ['GET', `/v2/rooms/${id}/members`],
      ['PUT', `/v2/rooms/${id}/members/x`],
      ['DELETE', `/v2/rooms/${id}/members/x`],
      ['DELETE', `/v2/rooms/${id}/members`],
      ['PUT', `/v2/rooms/${id.slice(1)}/members`],
      ['PUT', `/v2/rooms/${id}x/members`],
      ['PUT', `/v2/me/sandboxes/${randomUUID()}/guests`],
      ['GET', '/v2/me/official-models'],
      ['GET', '/v2/me/guest-of']
    ] as const) {
      expect(consoleMayAsk(method, p), `${method} ${p}`).toBe(false)
    }
  })

  it('a console session lists and changes rooms, and is refused a neighbour', async () => {
    const { owner, room } = await roomOf('con')
    const page = consoleOf(owner.username)
    expect((await listOf(page)).map((r) => r.id)).toContain(room.id)
    const ana = await world.host('ana')
    expect(names(await viewOf(await putMembers(page, room.id, [ana.username])))).toEqual([owner.username, ana.username])
    const neighbour = await world.call('GET', '/v2/me/official-models', undefined, bearer(page.token))
    expect(neighbour.status).toBe(403)
    expect(await errorOf(neighbour)).toBe('console_scope')
    const legacy = await world.call('PUT', `/v2/me/sandboxes/${randomUUID()}/guests`, { usernames: [] }, bearer(page.token))
    expect(legacy.status).toBe(403)
  })
})

describe('any device of the person may change a room', () => {
  it('a phone of the owner changes members, as a machine does', async () => {
    const { owner, room } = await roomOf('ph')
    const phone = await world.joined(owner, await world.codeFor(owner.token, { current: 'correct horse battery staple' }), device('phone', 'iPhone'))
    expect((await putMembers(phone, room.id, [])).status).toBe(200)
  })
})
