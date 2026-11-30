import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Accounts } from '../src/main/account-v2'
import { ROOM_INVITE_CHANNELS, registerRoomInviteIpc, roomInviteHandlers, type RoomInviteClient } from '../src/main/room-invites-ipc'

/**
 * ROOM INVITE LINKS FROM THE DESKTOP (step 4): the account client's four calls
 * (account-v2.ts · roomInvitesNew, roomInvitesRevoke, roomInviteLookup,
 * roomInviteAccept) against a scripted registry, and the IPC table main
 * registers through its ownerOnly guard (room-invites-ipc.ts).
 */

const ORIGIN = 'https://registry.test'
const PASSWORD = 'correct-horse-battery'
const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'
const SANDBOX = '11111111-2222-4333-8444-555555555555'
const INVITE = { token: TOKEN, url: `https://console.cookrew.dev/invite#${TOKEN}`, expiresAt: 2e12 }
const PREVIEW = { room: { id: 'room_1', account: 'carol', workspace: 'main', owner: 'carol' }, expiresAt: 2e12 }
const ROOM = { id: 'room_1', deviceId: SANDBOX, account: 'carol', workspace: 'main', owner: 'carol', members: [{ username: 'carol', role: 'owner' }, { username: 'drej', role: 'member' }], state: 'open', createdAt: 1, endsAt: 2e12, lastMessageAt: 0 }

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A signed-in account whose next answers are `replies`, and what it was asked. */
async function signedIn(replies: readonly { status: number; body?: unknown }[]): Promise<{ it: Accounts; asked: { url: string; method: string; body: unknown; auth: string | null }[] }> {
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-room-invites-'))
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

describe('the owner makes and takes back a link', () => {
  it('POSTs to the room’s invites with its session, and reads the link', async () => {
    const { it, asked } = await signedIn([{ status: 201, body: INVITE }])
    expect(await it.roomInvitesNew('room_1')).toEqual({ ok: true, value: INVITE })
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/rooms/room_1/invites`, method: 'POST', body: {}, auth: 'Bearer tok' })
  })

  it.each([
    `https://console.cookrew.dev/invite?t=${TOKEN}`,
    `https://console.cookrew.dev/invite#${TOKEN.slice(1)}`,
    `https://wrong.invalid/invite#${TOKEN}`
  ])('refuses a noncanonical link response', async (url) => {
    const query = await signedIn([{ status: 201, body: { ...INVITE, url } }])
    expect(await query.it.roomInvitesNew('room_1')).toEqual({ ok: false, error: 'bad_answer' })
  })

  it.each([
    [403, 'not_owner'],
    [403, 'sandbox_device'],
    [404, 'not_found'],
    [409, 'room_ended'],
    [429, 'rate_limited']
  ])('a mint refused %s %s keeps the code', async (status, error) => {
    const { it } = await signedIn([{ status, body: { error } }])
    expect(await it.roomInvitesNew('room_1')).toEqual({ ok: false, error })
  })

  it('revokes with a DELETE of that token, and a 204 is done', async () => {
    const { it, asked } = await signedIn([{ status: 204 }])
    expect(await it.roomInvitesRevoke('room_1', TOKEN)).toEqual({ ok: true, value: true })
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/rooms/room_1/invites/${TOKEN}`, method: 'DELETE' })
    const refused = await signedIn([{ status: 403, body: { error: 'not_owner' } }])
    expect(await refused.it.roomInvitesRevoke('room_1', TOKEN)).toEqual({ ok: false, error: 'not_owner' })
  })
})

describe('anyone signed in looks a link up and joins', () => {
  it('looks it up: which room, and whether this account is in it', async () => {
    const { it, asked } = await signedIn([{ status: 200, body: { ...PREVIEW, alreadyMember: true } }])
    expect(await it.roomInviteLookup(TOKEN)).toEqual({ ok: true, value: { ...PREVIEW, alreadyMember: true } })
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/room-invites/${TOKEN}`, method: 'GET', auth: 'Bearer tok' })
  })

  it.each([
    [404, 'not_found'],
    [410, 'invite_expired'],
    [409, 'room_ended']
  ])('a lookup answered %s says %s', async (status, error) => {
    const { it } = await signedIn([{ status, body: { error, message: 'words' } }])
    expect(await it.roomInviteLookup(TOKEN)).toEqual({ ok: false, error })
  })

  it('accepts in so many words, and is answered the room it joined', async () => {
    const { it, asked } = await signedIn([{ status: 200, body: ROOM }])
    expect(await it.roomInviteAccept(TOKEN)).toEqual({ ok: true, value: ROOM })
    expect(asked[0]).toMatchObject({ url: `${ORIGIN}/v2/room-invites/${TOKEN}`, method: 'POST', body: { accept: true } })
  })

  it.each([
    [403, 'sandbox_device'],
    [400, 'guest_full'],
    [410, 'invite_expired'],
    [429, 'rate_limited']
  ])('an accept refused %s %s keeps the code', async (status, error) => {
    const { it } = await signedIn([{ status, body: { error } }])
    expect(await it.roomInviteAccept(TOKEN)).toEqual({ ok: false, error })
  })

  it('a 401 ends the session as every other call does', async () => {
    const { it } = await signedIn([{ status: 401, body: { error: 'unauthenticated' } }])
    expect(await it.roomInviteAccept(TOKEN)).toEqual({ ok: false, error: 'session-expired' })
    expect(it.sessionLive()).toBe(false)
  })
})

describe('the IPC table main registers through ownerOnly', () => {
  const fake = (): RoomInviteClient & Record<string, ReturnType<typeof vi.fn>> => ({
    roomInvitesNew: vi.fn(async () => ({ ok: true as const, value: INVITE })),
    roomInvitesRevoke: vi.fn(async () => ({ ok: true as const, value: true as const })),
    roomInviteLookup: vi.fn(async () => ({ ok: true as const, value: PREVIEW })),
    roomInviteAccept: vi.fn(async () => ({ ok: true as const, value: ROOM as never }))
  })

  it('registers exactly its four channels, each through the register it is given', () => {
    const register = vi.fn()
    registerRoomInviteIpc(register, fake())
    expect(register.mock.calls.map((call) => call[0])).toEqual([...ROOM_INVITE_CHANNELS])
    expect(ROOM_INVITE_CHANNELS).toEqual(['room-invites:new', 'room-invites:revoke', 'room-invite:lookup', 'room-invite:accept'])
  })

  it('hands well-formed calls to the account client', async () => {
    const client = fake()
    const handlers = roomInviteHandlers(client)
    await handlers['room-invites:new']('room_1')
    await handlers['room-invites:revoke']('room_1', TOKEN)
    await handlers['room-invite:lookup'](TOKEN)
    await handlers['room-invite:accept'](TOKEN)
    expect(client.roomInvitesNew).toHaveBeenCalledWith('room_1')
    expect(client.roomInvitesRevoke).toHaveBeenCalledWith('room_1', TOKEN)
    expect(client.roomInviteLookup).toHaveBeenCalledWith(TOKEN)
    expect(client.roomInviteAccept).toHaveBeenCalledWith(TOKEN)
  })

  it('refuses what is no room id or no token, and asks nobody', async () => {
    const client = fake()
    const handlers = roomInviteHandlers(client)
    expect(await handlers['room-invites:new']('a/b')).toEqual({ ok: false, error: 'bad_input' })
    expect(await handlers['room-invites:revoke']('room_1', 'short')).toEqual({ ok: false, error: 'bad_input' })
    expect(await handlers['room-invite:lookup'](42)).toEqual({ ok: false, error: 'bad_input' })
    expect(await handlers['room-invite:accept'](`${TOKEN}?x=1`)).toEqual({ ok: false, error: 'bad_input' })
    for (const call of Object.values(client)) expect(call).not.toHaveBeenCalled()
  })
})
