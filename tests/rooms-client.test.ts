import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Accounts } from '../src/main/account-v2'
import { registerRoomIpc, type RoomsClient } from '../src/main/room/room-ipc'
import { createGuestClient } from '../src/main/room/guest-client'
import { membersOf, roomsWireOf } from '../src/shared/rooms-answer'
import { parseRoomView } from '../src/shared/rooms'

/**
 * ROOMS AT THE REGISTRY, FROM THE DESKTOP (redesign 2026-11-30): the account
 * client's four calls (account-v2.ts · rooms, shareRoom, transferRoom,
 * leaveRoom) against a scripted registry, every refusal keeping its own code,
 * and the rooms:* IPC refusing what it cannot send before it asks anybody.
 */

const ORIGIN = 'https://registry.test'
const PASSWORD = 'correct-horse-battery'
const SANDBOX = '11111111-2222-4333-8444-555555555555'
const ROOM = { id: 'room_1', deviceId: SANDBOX, account: 'drej', workspace: 'main', owner: 'drej', members: [{ username: 'drej', role: 'owner' }, { username: 'mira', role: 'member' }], state: 'open', createdAt: 1, endsAt: 2e12, lastMessageAt: 5 }
const JOINED = { ...ROOM, id: 'room_2', account: 'carol', owner: 'carol', members: [{ username: 'carol', role: 'owner' }, { username: 'drej', role: 'member' }] }

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A signed-in account whose next answers are `replies`, and what it was asked. */
async function signedIn(replies: readonly { status: number; body?: unknown }[]): Promise<{ it: Accounts; asked: { url: string; method: string; body: unknown; auth: string | null }[] }> {
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-rooms-'))
  dirs.push(base)
  const all = [{ status: 201, body: { username: 'drej', deviceId: 'ignored', session: { token: 'tok', exp: Date.now() + 3.6e6 } } }, ...replies]
  const asked: { url: string; method: string; body: unknown; auth: string | null }[] = []
  let index = 0
  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    const reply = all[Math.min(index, all.length - 1)]
    index += 1
    if (index > 1) asked.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : null, auth: new Headers(init?.headers).get('authorization') })
    const body = reply.status === 204 || reply.body === undefined ? null : JSON.stringify(reply.body)
    return Promise.resolve(new Response(body, { status: reply.status, headers: { 'content-type': 'application/json' } }))
  }
  const it = new Accounts({ base, origin: ORIGIN, fetch })
  await it.claim({ username: 'drej', password: PASSWORD })
  return { it, asked }
}

describe('a registry answer, read the same on both ends', () => {
  it('parses a success, and calls a 2xx it cannot read a bad answer', () => {
    expect(roomsWireOf(200, ROOM, parseRoomView)).toEqual({ ok: true, value: ROOM })
    expect(roomsWireOf(200, { id: 1 }, parseRoomView)).toEqual({ ok: false, error: 'bad_answer' })
    expect(roomsWireOf(204, null, () => true)).toEqual({ ok: true, value: true })
  })

  it('keeps the registry’s code, and its own for nothing, a 401 and a 429', () => {
    expect(roomsWireOf(0, null, parseRoomView)).toEqual({ ok: false, error: 'offline' })
    expect(roomsWireOf(401, { error: 'unauthenticated' }, parseRoomView)).toEqual({ ok: false, error: 'session-expired' })
    expect(roomsWireOf(429, {}, parseRoomView)).toEqual({ ok: false, error: 'rate_limited' })
    expect(roomsWireOf(403, { error: 'not_owner', message: 'x' }, parseRoomView)).toEqual({ ok: false, error: 'not_owner' })
    expect(roomsWireOf(500, { error: '<b>nope</b>' }, parseRoomView)).toEqual({ ok: false, error: 'http_500' })
    expect(roomsWireOf(400, { error: 'unknown_user', usernames: ['zed', 'BAD NAME'] }, parseRoomView)).toEqual({ ok: false, error: 'unknown_user', usernames: ['zed'] })
  })

  it('reads typed members, and refuses a name that is none or a list past 20 rather than cutting it', () => {
    expect(membersOf('@Mira, bob  bob')).toEqual(['mira', 'bob'])
    expect(membersOf(['mira', '@carol'])).toEqual(['mira', 'carol'])
    expect(membersOf('mira bad_name!')).toBeNull()
    expect(membersOf(Array.from({ length: 21 }, (_, i) => `u${i}`))).toBeNull()
    expect(membersOf(Array.from({ length: 20 }, (_, i) => `u${i}`))).toHaveLength(20)
    expect(membersOf(42)).toBeNull()
  })
})

describe('the account client’s room calls', () => {
  it('lists the rooms it owns and the ones it is in, with its session', async () => {
    const { it, asked } = await signedIn([{ status: 200, body: { rooms: [ROOM, JOINED] } }])
    const answer = await it.rooms()
    expect(answer.ok && answer.value.map((room) => room.id)).toEqual(['room_1', 'room_2'])
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/me/rooms`, method: 'GET', auth: 'Bearer tok' })
  })

  it('a list with one row it cannot read is not a list', async () => {
    const { it } = await signedIn([{ status: 200, body: { rooms: [ROOM, { id: 'x' }] } }])
    expect(await it.rooms()).toEqual({ ok: false, error: 'bad_answer' })
  })

  it('shares: PUTs the whole member list to the room, its id kept to one path segment', async () => {
    const { it, asked } = await signedIn([{ status: 200, body: ROOM }])
    expect(await it.shareRoom('room_1', ['mira'])).toEqual({ ok: true, value: ROOM })
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/rooms/room_1/members`, method: 'PUT', body: { usernames: ['mira'] } })
    const odd = await signedIn([{ status: 404, body: { error: 'not_found' } }])
    await odd.it.shareRoom('a/b', [])
    expect(odd.asked[0].url).toBe(`${ORIGIN}/v2/rooms/a%2Fb/members`)
  })

  it.each([
    [400, 'bad_members'],
    [400, 'guest_full'],
    [403, 'not_owner'],
    [404, 'not_found'],
    [409, 'room_ended'],
    [429, 'rate_limited']
  ])('a share refused %s %s keeps the code', async (status, error) => {
    const { it } = await signedIn([{ status, body: { error, message: 'the registry’s words' } }])
    expect(await it.shareRoom('room_1', ['mira'])).toEqual({ ok: false, error })
  })

  it('a share naming nobody says which names', async () => {
    const { it } = await signedIn([{ status: 400, body: { error: 'unknown_user', usernames: ['zed'] } }])
    expect(await it.shareRoom('room_1', ['zed'])).toEqual({ ok: false, error: 'unknown_user', usernames: ['zed'] })
  })

  it.each([
    [400, 'not_member'],
    [403, 'not_owner'],
    [404, 'not_found'],
    [409, 'room_ended'],
    [429, 'rate_limited']
  ])('a hand-over refused %s %s keeps the code', async (status, error) => {
    const { it, asked } = await signedIn([{ status, body: { error } }])
    expect(await it.transferRoom('room_1', 'mira')).toEqual({ ok: false, error })
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/rooms/room_1/owner`, method: 'PUT', body: { username: 'mira' } })
  })

  it('hands over, and the answer is the room with its new owner', async () => {
    const handed = { ...ROOM, owner: 'mira' }
    const { it } = await signedIn([{ status: 200, body: handed }])
    expect(await it.transferRoom('room_1', 'mira')).toEqual({ ok: true, value: handed })
  })

  it('leaves on a 204, and an owner is told to hand the room over first', async () => {
    const left = await signedIn([{ status: 204 }])
    expect(await left.it.leaveRoom('room_2')).toEqual({ ok: true, value: true })
    expect(left.asked[0]).toMatchObject({ url: `${ORIGIN}/v2/rooms/room_2/members/me`, method: 'DELETE' })
    const owner = await signedIn([{ status: 409, body: { error: 'owner_must_transfer' } }])
    expect(await owner.it.leaveRoom('room_1')).toEqual({ ok: false, error: 'owner_must_transfer' })
    const limited = await signedIn([{ status: 429, body: { error: 'rate_limited' } }])
    expect(await limited.it.leaveRoom('room_2')).toEqual({ ok: false, error: 'rate_limited' })
  })

  it('a 401 ends the session as every other call does', async () => {
    const { it } = await signedIn([{ status: 401, body: { error: 'unauthenticated' } }])
    expect(await it.rooms()).toEqual({ ok: false, error: 'session-expired' })
    expect(it.sessionLive()).toBe(false)
  })
})

describe('the rooms IPC', () => {
  const table = (rooms: RoomsClient): Map<string, (...args: unknown[]) => unknown> => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const client = createGuestClient({ publicJwk: () => null, sign: () => null, mintPass: async () => ({ ok: false, reason: 'denied' }), relayed: async () => ({ ok: false, reason: 'offline' }) })
    registerRoomIpc({ handle: (channel, handler) => void handlers.set(channel, handler), client, push: () => undefined, rooms })
    return handlers
  }
  const fake = (): RoomsClient & { [K in keyof RoomsClient]: ReturnType<typeof vi.fn> } => ({
    list: vi.fn(async () => ({ ok: true as const, value: [] })),
    share: vi.fn(async () => ({ ok: true as const, value: parseRoomView(ROOM)! })),
    transfer: vi.fn(async () => ({ ok: true as const, value: parseRoomView(ROOM)! })),
    leave: vi.fn(async () => ({ ok: true as const, value: true as const }))
  })

  it('registers the four rooms channels, and the guest-list channels are gone', () => {
    const handlers = table(fake())
    expect([...handlers.keys()].filter((one) => one.startsWith('rooms:')).sort()).toEqual(['rooms:leave', 'rooms:list', 'rooms:share', 'rooms:transfer'])
    expect(handlers.has('sandbox:guests')).toBe(false)
    expect(handlers.has('sandbox:set-guests')).toBe(false)
  })

  it('refuses a room id that is no id before any call', async () => {
    const rooms = fake()
    const handlers = table(rooms)
    for (const id of ['../x', 'a/b', '', 'x'.repeat(65), 42, undefined]) {
      expect(await handlers.get('rooms:share')?.(id, ['mira'])).toEqual({ ok: false, error: 'not_found' })
      expect(await handlers.get('rooms:transfer')?.(id, 'mira')).toEqual({ ok: false, error: 'not_found' })
      expect(await handlers.get('rooms:leave')?.(id)).toEqual({ ok: false, error: 'not_found' })
    }
    expect(rooms.share).not.toHaveBeenCalled()
    expect(rooms.transfer).not.toHaveBeenCalled()
    expect(rooms.leave).not.toHaveBeenCalled()
  })

  it('sends typed members as usernames, and refuses names that cannot be any', async () => {
    const rooms = fake()
    const handlers = table(rooms)
    await handlers.get('rooms:share')?.('room_1', '@Mira, bob bob')
    expect(rooms.share).toHaveBeenCalledWith('room_1', ['mira', 'bob'])
    expect(await handlers.get('rooms:share')?.('room_1', 'mira bad_name!')).toEqual({ ok: false, error: 'bad_members' })
    expect(await handlers.get('rooms:share')?.('room_1', { usernames: ['x'] })).toEqual({ ok: false, error: 'bad_members' })
    expect(await handlers.get('rooms:transfer')?.('room_1', 'Not A Name')).toEqual({ ok: false, error: 'not_member' })
    await handlers.get('rooms:transfer')?.('room_1', '@Mira')
    expect(rooms.transfer).toHaveBeenCalledWith('room_1', 'mira')
  })
})
