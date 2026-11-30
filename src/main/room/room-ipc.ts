import { roomKeyOf, ROOM_TEXT_MAX, ROOM_USERNAME, type RoomMessage } from '../../shared/room'
import type { RoomView } from '../../shared/rooms'
import { isRoomId, membersOf, type RoomsWire } from '../../shared/rooms-answer'
import type { GuestClient, GuestAnswer, RoomKey } from './guest-client'

/**
 * ROOMS OVER IPC (S6), for the owner's window only (index.ts wraps every
 * handler in ownerOnly):
 *
 *   room:open|messages|send|diff      one call into a room of another account, as a guest
 *   room:watch / room:unwatch         new messages pushed as `room:event`
 *   rooms:list                        every room this account owns or is in (GET /v2/me/rooms)
 *   rooms:share|transfer|leave        the owner's member list, a new owner, leaving one
 *
 * Every argument is checked here; the renderer names a room by owner and
 * device id and is answered messages, never a pass or a key.
 */

export interface RoomEvent {
  readonly owner: string
  readonly deviceId: string
  readonly messages?: readonly RoomMessage[]
  /** The stream is over for good: 401/403 (no longer a guest) or 404 (no room). */
  readonly ended?: number
}

export interface RoomIpcDeps {
  readonly handle: (channel: string, handler: (...args: unknown[]) => unknown) => void
  readonly client: GuestClient
  readonly push: (event: RoomEvent) => void
  /** The registry's room routes, through the account client (account-v2.ts · rooms…). */
  readonly rooms: RoomsClient
  readonly sleep?: (ms: number) => Promise<void>
}

export interface RoomsClient {
  list(): Promise<RoomsWire<RoomView[]>>
  share(roomId: string, usernames: readonly string[]): Promise<RoomsWire<RoomView>>
  transfer(roomId: string, username: string): Promise<RoomsWire<RoomView>>
  leave(roomId: string): Promise<RoomsWire<true>>
}

const BAD: GuestAnswer = { status: 0, body: null }
const NOT_A_ROOM = { ok: false, error: 'not_found' } as const
const BAD_MEMBERS = { ok: false, error: 'bad_members' } as const

const RETRY_FIRST_MS = 2_000
const RETRY_MOST_MS = 30_000

const afterOf = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0)

/** The stream of one room, held open: reconnected after a drop, ended for good on a refusal. */
function watch(deps: RoomIpcDeps, room: RoomKey, from: number): () => void {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.()))
  let stopped = false
  let stop: (() => void) | null = null
  let last = from
  let wait = RETRY_FIRST_MS
  const open = (): void => {
    if (stopped) return
    stop = deps.client.stream(
      room,
      last,
      (message) => {
        last = Math.max(last, message.id)
        wait = RETRY_FIRST_MS
        deps.push({ ...room, messages: [message] })
      },
      (status) => {
        if (stopped) return
        if (status === 401 || status === 403 || status === 404) {
          deps.push({ ...room, ended: status })
          return
        }
        void sleep(wait).then(open)
        wait = Math.min(wait * 2, RETRY_MOST_MS)
      }
    )
  }
  open()
  return () => {
    stopped = true
    stop?.()
  }
}

export function registerRoomIpc(deps: RoomIpcDeps): { stopAll: () => void } {
  let watching = new Map<string, () => void>()
  const unwatch = (key: string): void => {
    watching.get(key)?.()
    watching = new Map([...watching].filter(([one]) => one !== key))
  }
  const asRoom = (owner: unknown, deviceId: unknown): RoomKey | null => roomKeyOf(owner, deviceId)
  const { handle } = deps

  handle('room:open', (owner, deviceId) => {
    const room = asRoom(owner, deviceId)
    return room ? deps.client.call(room, 'GET', 'api/room') : BAD
  })
  handle('room:messages', (owner, deviceId, after) => {
    const room = asRoom(owner, deviceId)
    return room ? deps.client.call(room, 'GET', `api/room/messages?after=${afterOf(after)}`) : BAD
  })
  handle('room:send', (owner, deviceId, text) => {
    const room = asRoom(owner, deviceId)
    if (!room || typeof text !== 'string' || text.trim() === '' || text.length > ROOM_TEXT_MAX) return BAD
    return deps.client.call(room, 'POST', 'api/room/messages', { text })
  })
  handle('room:diff', (owner, deviceId) => {
    const room = asRoom(owner, deviceId)
    return room ? deps.client.call(room, 'GET', 'api/room/diff') : BAD
  })
  handle('room:watch', (owner, deviceId, after) => {
    const room = asRoom(owner, deviceId)
    if (!room) return false
    const key = `${room.owner}/${room.deviceId}`
    unwatch(key)
    watching = new Map([...watching, [key, watch(deps, room, afterOf(after))]])
    return true
  })
  handle('room:unwatch', (owner, deviceId) => {
    const room = asRoom(owner, deviceId)
    if (room) unwatch(`${room.owner}/${room.deviceId}`)
    return true
  })
  handle('rooms:list', () => deps.rooms.list())
  handle('rooms:share', (roomId, typed) => {
    if (!isRoomId(roomId)) return NOT_A_ROOM
    const names = membersOf(typed)
    return names === null ? BAD_MEMBERS : deps.rooms.share(roomId, names)
  })
  handle('rooms:transfer', (roomId, username) => {
    if (!isRoomId(roomId)) return NOT_A_ROOM
    const name = typeof username === 'string' ? username.trim().replace(/^@/, '').toLowerCase() : ''
    return ROOM_USERNAME.test(name) ? deps.rooms.transfer(roomId, name) : { ok: false, error: 'not_member' }
  })
  handle('rooms:leave', (roomId) => (isRoomId(roomId) ? deps.rooms.leave(roomId) : NOT_A_ROOM))
  return {
    stopAll: () => {
      for (const stop of watching.values()) stop()
      watching = new Map()
    }
  }
}
