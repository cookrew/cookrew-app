import { chatErrorOf, chatMessagesOf, chatRoomOf, collabNowOf, type ChatAnswer, type ChatRoomNow, type RoomRow } from '../../../shared/room-chat'
import type { RoomMessage } from '../../../shared/room'
import { parseMemberCards, parseMemberGrants } from '../../../shared/room-cards'
import { parseRoomInvite } from '../../../shared/room-invites'
import { parseRoomView, parseRoomViews, type RoomView } from '../../../shared/rooms'
import { leftOf, membersOf, roomsWireOf, type RoomsWire } from '../../../shared/rooms-answer'
import type { RemoteMachineAnswer } from '../../../shared/remote-machine-calls'
import type { ShareSheetApi } from '../room-chat/RoomShareSheet'
import { sameAccount } from '../zoom/shared-sandbox'
import type { RegistryCall } from './console-session'

/**
 * THE OWNER'S ROOM ON THE CONSOLE (owner 2026-12-05: the console's Devices
 * page works as the desktop's). The desktop's sandbox card carries its room's
 * avatars and SHARE, and SHARE opens the Share sheet (room-chat/RoomShareSheet.tsx),
 * which asks the desktop's main process (main/room/room-chat.ts). The console
 * has no main process, so this is the same owner's half of it, wired to what
 * the page has:
 *
 *   the registry  GET /v2/me/rooms, PUT /v2/rooms/:id/members, the invite links,
 *                 with this page's session (registry console-scope.ts lets each)
 *   the sandbox   its api/room… over this page's relay, keyed by its device id
 *                 (relay-machine-call.ts; the same allow-list the desktop relays)
 *
 * Only the owner's: a member's room on the console is its own lane
 * (console-room-api.ts). No Leave: an owner never leaves its own room.
 */

/** One call on one of the account's machines, as the page's relay answers it (machine-caller.ts). */
export type OwnerMachineCall = (deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<RemoteMachineAnswer>

export interface ConsoleOwnerRoomDeps {
  readonly registry: RegistryCall
  readonly session: {
    /** A token good for a while yet; null when signed out. */
    readonly fresh: () => Promise<string | null>
    /** The registry refused the token. */
    readonly refused: () => void
  }
  /** Who is signed in on this page. */
  readonly username: string
  readonly call: OwnerMachineCall
  readonly now?: () => number
}

/** How long the rooms list is trusted for (as main/room/room-chat.ts · ROOMS_FRESH_MS). */
export const OWNER_ROOMS_FRESH_MS = 30_000
const PAGES_MAX = 5
const PAGE = 200
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/
const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/
const NO_ANSWER = { status: 0, body: null } as const

/**
 * This account's own room on a sandbox, as the desktop's card row reads it
 * (main/room/room-chat.ts · rowOf): the owner first, then the members. Null
 * for a room another account owns, or none.
 */
export function ownRoomRowOf(rooms: readonly RoomView[], username: string, deviceId: string): RoomRow | null {
  const id = deviceId.toLowerCase()
  const room = rooms.find((one) => one.deviceId.toLowerCase() === id && sameAccount(one.account, username))
  if (!room) return null
  const others = room.members.filter((one) => !sameAccount(one.username, room.account)).map((one) => ({ username: one.username, role: 'member' as const }))
  return {
    deviceId: room.deviceId,
    roomId: room.id,
    owner: room.account,
    workspace: room.workspace,
    state: room.state,
    role: 'owner',
    members: [{ username: room.account, role: 'owner' }, ...others]
  }
}

const jsonOf = (answer: RemoteMachineAnswer): { status: number; body: unknown } => ('body' in answer ? { status: answer.status, body: answer.body } : { status: 0, body: null })

export function createConsoleOwnerRoomApi(deps: ConsoleOwnerRoomDeps): ShareSheetApi {
  const now = deps.now ?? Date.now
  let held: { readonly at: number; readonly rooms: readonly RoomView[] } | null = null

  /** A registry call with this page's session; a 401 tells the session it is finished. */
  const registry = async <T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body: unknown, parse: (raw: unknown) => T | null): Promise<RoomsWire<T>> => {
    const token = await deps.session.fresh()
    if (token === null) return { ok: false, error: 'session-expired' }
    const answer = await deps.registry(method, path, body, { authorization: `Bearer ${token}` }).catch(() => NO_ANSWER)
    if (answer.status === 401) deps.session.refused()
    return roomsWireOf(answer.status, answer.body, parse)
  }

  const roomsNow = async (fresh = false): Promise<readonly RoomView[] | null> => {
    if (!fresh && held !== null && now() - held.at < OWNER_ROOMS_FRESH_MS) return held.rooms
    const read = await registry('GET', '/v2/me/rooms', undefined, parseRoomViews)
    if (!read.ok) return held?.rooms ?? null
    held = { at: now(), rooms: read.value }
    return read.value
  }

  /** This account's own room on the sandbox: from the held list, else read again once. */
  const ownRoom = async (deviceId: unknown): Promise<RoomView | null> => {
    if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) return null
    const find = (rooms: readonly RoomView[] | null): RoomView | null =>
      rooms?.find((one) => one.deviceId.toLowerCase() === deviceId.toLowerCase() && sameAccount(one.account, deps.username)) ?? null
    return find(await roomsNow()) ?? find(await roomsNow(true))
  }

  const machine = async (deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>): Promise<{ status: number; body: unknown }> =>
    jsonOf(await deps.call(deviceId, method, route, body).catch((): RemoteMachineAnswer => NO_ANSWER))

  const messagesAfter = async (deviceId: string, after: number): Promise<RoomMessage[]> => {
    let last = after
    let all: RoomMessage[] = []
    for (let page = 0; page < PAGES_MAX; page++) {
      const answer = await machine(deviceId, 'GET', `api/room/messages?after=${last}`)
      if (answer.status !== 200) break
      const got = chatMessagesOf(answer.body).filter((one) => one.id > last)
      all = [...all, ...got]
      if (got.length < PAGE) break
      last = got[got.length - 1].id
    }
    return all
  }

  const answered = <T>(answer: { status: number; body: unknown }, parse: (raw: unknown) => T | null): ChatAnswer<T> => {
    if (answer.status !== 200) return { ok: false, error: chatErrorOf(answer.status, answer.body) }
    const value = parse(answer.body)
    return value === null ? { ok: false, error: 'failed' } : { ok: true, value }
  }

  return {
    chatRoom: async (deviceId, after) => {
      const room = await ownRoom(deviceId)
      if (room === null) return { ok: false, error: 'no_room' }
      const info = await machine(room.deviceId, 'GET', 'api/room')
      if (info.status !== 200) return { ok: false, error: chatErrorOf(info.status, info.body) }
      const parsed: ChatRoomNow | null = chatRoomOf(info.body, { role: 'owner', roomId: room.id, deviceId: room.deviceId })
      if (parsed === null) return { ok: false, error: 'failed' }
      // The registry ends a room with its sandbox; the sandbox may not have heard yet.
      const shown: ChatRoomNow = room.state === 'ended' ? { ...parsed, state: 'ended' } : parsed
      const from = typeof after === 'number' && Number.isSafeInteger(after) && after >= 0 ? after : 0
      return { ok: true, value: { room: shown, messages: await messagesAfter(room.deviceId, from) } }
    },
    chatShare: async (deviceId, typed) => {
      const names = membersOf(typed)
      if (names === null) return { ok: false, error: 'bad_text' }
      const room = await ownRoom(deviceId)
      if (room === null) return { ok: false, error: 'removed' }
      const answer = await registry('PUT', `/v2/rooms/${encodeURIComponent(room.id)}/members`, { usernames: names }, parseRoomView)
      if (!answer.ok) return { ok: false, error: chatErrorOf(answer.error === 'offline' ? 0 : 400, { error: answer.error }) }
      held = null
      return { ok: true, value: answer.value.members.filter((one) => one.role === 'member').map((one) => one.username) }
    },
    roomInvitesNew: (roomId) => registry('POST', `/v2/rooms/${encodeURIComponent(roomId)}/invites`, {}, parseRoomInvite),
    roomInvitesRevoke: (roomId, token) => registry('DELETE', `/v2/rooms/${encodeURIComponent(roomId)}/invites/${encodeURIComponent(token)}`, undefined, leftOf),
    chatCollab: async (deviceId, on, ack) => {
      const room = await ownRoom(deviceId)
      if (room === null) return { ok: false, error: 'removed' }
      const answer = on === undefined ? await machine(room.deviceId, 'GET', 'api/room/collab') : await machine(room.deviceId, 'POST', 'api/room/collab', { on, ...(ack !== undefined ? { ack } : {}) })
      return answered(answer, collabNowOf)
    },
    chatCards: async (deviceId) => {
      const room = await ownRoom(deviceId)
      if (room === null) return { ok: false, error: 'removed' }
      return answered(await machine(room.deviceId, 'GET', 'api/room/cards'), parseMemberCards)
    },
    chatCardGrant: async (deviceId, cardId, username, on) => {
      if (!CARD_ID.test(cardId)) return { ok: false, error: 'no_room' }
      const room = await ownRoom(deviceId)
      if (room === null) return { ok: false, error: 'removed' }
      return answered(await machine(room.deviceId, 'POST', `api/room/cards/${cardId}/grants`, { username, on }), parseMemberGrants)
    }
  }
}
