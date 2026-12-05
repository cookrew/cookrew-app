import { describe, expect, it } from 'vitest'
import { createConsoleOwnerRoomApi, ownRoomRowOf, OWNER_ROOMS_FRESH_MS } from '../src/renderer/src/console/console-owner-room'
import type { RoomView } from '../src/shared/rooms'
import { roomInviteUrl } from '../src/shared/room-invites'
import type { RemoteMachineAnswer } from '../src/shared/remote-machine-calls'

/**
 * THE OWNER'S SHARE SHEET ON THE CONSOLE (owner 2026-12-05): the desktop's
 * sheet asks main; the console answers the same methods from the registry
 * (its session) and the sandbox (its relay), and only for this account's own room.
 */

const ROOM_ID = 'r'.repeat(22)
const DEVICE = 'sbx-1'

const room = (over: Partial<RoomView> = {}): RoomView => ({
  id: ROOM_ID,
  deviceId: DEVICE,
  account: 'drej',
  workspace: 'main',
  owner: 'drej',
  members: [
    { username: 'drej', role: 'owner' },
    { username: 'mira', role: 'member' }
  ],
  state: 'open',
  createdAt: 1,
  endsAt: 2,
  lastMessageAt: 0,
  ...over
})

interface Seen {
  registry: { method: string; path: string; body: unknown; auth: string | undefined }[]
  machine: { id: string; method: string; route: string; body?: Record<string, unknown> }[]
  refused: number
}

function world(opts: { rooms?: RoomView[]; registry?: (method: string, path: string, body: unknown) => { status: number; body: unknown } | undefined; machine?: (route: string, method: string, body?: Record<string, unknown>) => RemoteMachineAnswer; token?: string | null; now?: () => number } = {}) {
  const seen: Seen = { registry: [], machine: [], refused: 0 }
  const api = createConsoleOwnerRoomApi({
    registry: async (method, path, body, headers) => {
      seen.registry.push({ method, path, body, auth: headers?.authorization })
      const own = opts.registry?.(method, path, body)
      if (own) return own
      if (method === 'GET' && path === '/v2/me/rooms') return { status: 200, body: { rooms: opts.rooms ?? [room()] } }
      return { status: 404, body: { error: 'not_found' } }
    },
    session: { fresh: async () => (opts.token === undefined ? 'tok' : opts.token), refused: () => void seen.refused++ },
    username: 'drej',
    call: async (id, method, route, body) => {
      seen.machine.push({ id, method, route, ...(body ? { body } : {}) })
      return opts.machine?.(route, method, body) ?? { status: 0, body: null }
    },
    now: opts.now
  })
  return { api, seen }
}

const ROOM_HERE = { owner: 'drej', workspace: 'main', state: 'open', members: [{ username: 'drej', role: 'owner' }, { username: 'mira', role: 'member' }], present: ['mira'], cardId: 'card-1', agent: { name: 'Claude', status: 'idle' } }

describe('ownRoomRowOf', () => {
  it('is this account’s own room on the sandbox, the owner first', () => {
    expect(ownRoomRowOf([room()], 'DREJ', 'SBX-1')).toEqual({
      deviceId: DEVICE,
      roomId: ROOM_ID,
      owner: 'drej',
      workspace: 'main',
      state: 'open',
      role: 'owner',
      members: [
        { username: 'drej', role: 'owner' },
        { username: 'mira', role: 'member' }
      ]
    })
  })

  it('is nothing for another account’s room, or another sandbox', () => {
    expect(ownRoomRowOf([room({ account: 'ada', owner: 'ada' })], 'drej', DEVICE)).toBeNull()
    expect(ownRoomRowOf([room()], 'drej', 'sbx-2')).toBeNull()
  })
})

describe('createConsoleOwnerRoomApi', () => {
  it('reads the room from the sandbox over the relay, with the registry’s room id', async () => {
    const { api, seen } = world({ machine: (route) => (route === 'api/room' ? { status: 200, body: ROOM_HERE } : { status: 200, body: { messages: [] } }) })
    const read = await api.chatRoom!(DEVICE, 999_999_999_999_999)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.value.room).toMatchObject({ role: 'owner', roomId: ROOM_ID, deviceId: DEVICE, owner: 'drej', present: ['mira'] })
    expect(seen.registry[0]).toMatchObject({ method: 'GET', path: '/v2/me/rooms', auth: 'Bearer tok' })
    expect(seen.machine.map((one) => `${one.id} ${one.method} ${one.route}`)).toEqual([`${DEVICE} GET api/room`, `${DEVICE} GET api/room/messages?after=999999999999999`])
  })

  it('says the room has ended when the registry ended it, whatever the sandbox still says', async () => {
    const { api } = world({ rooms: [room({ state: 'ended' })], machine: () => ({ status: 200, body: ROOM_HERE }) })
    const read = await api.chatRoom!(DEVICE)
    expect(read.ok && read.value.room.state).toBe('ended')
  })

  it('a sandbox with no own room is no_room (the sheet says how one opens), and asks no machine', async () => {
    const { api, seen } = world({ rooms: [] })
    expect(await api.chatRoom!(DEVICE)).toEqual({ ok: false, error: 'no_room' })
    expect(seen.machine).toEqual([])
    // Asked twice: the held list, then once fresh.
    expect(seen.registry.filter((one) => one.path === '/v2/me/rooms')).toHaveLength(2)
  })

  it('never acts on another account’s room', async () => {
    const { api, seen } = world({ rooms: [room({ account: 'ada', owner: 'ada' })] })
    expect(await api.chatShare!(DEVICE, ['carol'])).toEqual({ ok: false, error: 'removed' })
    expect(await api.chatCollab!(DEVICE)).toEqual({ ok: false, error: 'removed' })
    expect(seen.registry.some((one) => one.method === 'PUT')).toBe(false)
    expect(seen.machine).toEqual([])
  })

  it('shares by putting the whole member list, and reads the rooms again after', async () => {
    let t = 0
    const { api, seen } = world({
      now: () => t,
      registry: (method, path, body) =>
        method === 'PUT' ? { status: 200, body: { ...room(), members: [{ username: 'drej', role: 'owner' }, ...((body as { usernames: string[] }).usernames.map((username) => ({ username, role: 'member' })))] } } : undefined
    })
    const shared = await api.chatShare!(DEVICE, ['mira', '@carol'])
    expect(shared).toEqual({ ok: true, value: ['mira', 'carol'] })
    expect(seen.registry.find((one) => one.method === 'PUT')).toEqual({ method: 'PUT', path: `/v2/rooms/${ROOM_ID}/members`, body: { usernames: ['mira', 'carol'] }, auth: 'Bearer tok' })
    t = 1
    await api.chatCollab!(DEVICE)
    // The list was dropped after the change: read again though it is not yet stale.
    expect(seen.registry.filter((one) => one.path === '/v2/me/rooms')).toHaveLength(2)
    expect(t).toBeLessThan(OWNER_ROOMS_FRESH_MS)
  })

  it('a refused share is the registry’s word, as the desktop says it', async () => {
    const { api } = world({ registry: (method) => (method === 'PUT' ? { status: 400, body: { error: 'guest_full' } } : undefined) })
    expect(await api.chatShare!(DEVICE, ['carol'])).toEqual({ ok: false, error: 'full' })
  })

  it('a name that is no username is never sent', async () => {
    const { api, seen } = world()
    expect(await api.chatShare!(DEVICE, ['not a name!'])).toEqual({ ok: false, error: 'bad_text' })
    expect(seen.registry).toEqual([])
  })

  it('a 401 from the registry tells the session it is finished', async () => {
    const { api, seen } = world({ registry: () => ({ status: 401, body: { error: 'unauthenticated' } }) })
    expect(await api.chatRoom!(DEVICE)).toEqual({ ok: false, error: 'no_room' })
    expect(seen.refused).toBeGreaterThan(0)
  })

  it('signed out: nothing is asked of the registry', async () => {
    const { api, seen } = world({ token: null })
    expect(await api.chatRoom!(DEVICE)).toEqual({ ok: false, error: 'no_room' })
    expect(seen.registry).toEqual([])
  })

  it('makes and revokes an invite link at the registry', async () => {
    const token = 't'.repeat(40)
    const { api, seen } = world({
      registry: (method, path) =>
        method === 'POST' && path.endsWith('/invites')
          ? { status: 201, body: { token, url: roomInviteUrl(token), expiresAt: 5 } }
          : method === 'DELETE'
            ? { status: 204, body: null }
            : undefined
    })
    const made = await api.roomInvitesNew!(ROOM_ID)
    expect(seen.registry[0]).toMatchObject({ method: 'POST', path: `/v2/rooms/${ROOM_ID}/invites`, body: {} })
    expect(made).toEqual({ ok: true, value: { token, url: roomInviteUrl(token), expiresAt: 5 } })
    expect(await api.roomInvitesRevoke!(ROOM_ID, token)).toEqual({ ok: true, value: true })
    expect(seen.registry[1]).toMatchObject({ method: 'DELETE', path: `/v2/rooms/${ROOM_ID}/invites/${token}` })
  })

  it('collaboration: read and turned on the sandbox’s own route, the warning’s version carried', async () => {
    const { api, seen } = world({ machine: () => ({ status: 200, body: { consent: true, hosted: 'verified', on: true } }) })
    expect(await api.chatCollab!(DEVICE)).toEqual({ ok: true, value: { consent: true, hosted: 'verified', on: true } })
    await api.chatCollab!(DEVICE, true, 'room-collab/1')
    expect(seen.machine).toEqual([
      { id: DEVICE, method: 'GET', route: 'api/room/collab' },
      { id: DEVICE, method: 'POST', route: 'api/room/collab', body: { on: true, ack: 'room-collab/1' } }
    ])
  })

  it('a sandbox that does not answer is offline', async () => {
    const { api } = world()
    expect(await api.chatCollab!(DEVICE)).toEqual({ ok: false, error: 'offline' })
  })

  it('a grant names a plain card id only', async () => {
    const { api, seen } = world()
    expect(await api.chatCardGrant!(DEVICE, '../x', 'mira', true)).toEqual({ ok: false, error: 'no_room' })
    expect(seen.machine).toEqual([])
  })
})
