import { mentionsAgent, ROOM_TEXT_MAX, type RoomMessage } from './room'
import type { RoomView } from './rooms'
import { parseRoomAction } from './room-work'
import { membersOf, type RoomsWire } from './rooms-answer'
import {
  chatErrorOf,
  collabNowOf,
  type CollabNow,
  chatMessagesOf,
  chatRoomOf,
  sentMessageOf,
  type ChatAnswer,
  type ChatEvent,
  type ChatRole,
  type ChatRoomNow,
  type ChatRoomRead,
  type RoomRow
} from './room-chat'
import type { GuestAnswer, GuestClient } from './room-guest-client'

/**
 * A SHARED CARD'S ROOM, FROM THIS DESKTOP OR THE CONSOLE (Room UX v5): the card is the room's
 * when its machine is a sandbox with a room (the account's rooms list says
 * whose), and this module is how the window reads and speaks in it.
 *
 *   owner   this account's own sandbox: its api/room over the account's machine
 *           call line (shared/remote-machine-calls.ts), with the key held for it
 *   member  another account's sandbox this account is a member of: the guest
 *           client (guest-client.ts), with a guest pass and this device's key
 *
 *   room    the room's info and every message said, oldest first
 *   post    a chat line (no `@agent`): POST api/room/messages, no agent
 *   send    an ask (`@agent`, a word of its own): the same POST, which the
 *           sandbox's room agent answers through the card's own ask
 *           (room-ask.ts · askTerminal under the producer lease), marking the
 *           turn with who asked (marks.ts `author`): the reply is a turn
 *   watch   new messages pushed as `chat:event`
 *   share   the owner's member list (PUT /v2/rooms/:id/members)
 *   leave   a member leaves (DELETE /v2/rooms/:id/members/me)
 *
 * Every argument is checked here; the renderer names a sandbox by its device id
 * and is answered rooms and messages, never a pass, a key or a token.
 *
 * Pure (no node module, no DOM): the desktop runs it in main (main/room/room-chat.ts
 * adds its IPC), the console in its page (renderer/console/console-room-api.ts),
 * so a member's Room is the same Room on both.
 */

export type RoomCallAnswer = { readonly status: number; readonly body: unknown }

export interface RoomChatDeps {
  /** GET /v2/me/rooms through the account client. */
  readonly rooms: () => Promise<RoomsWire<RoomView[]>>
  readonly share: (roomId: string, usernames: readonly string[]) => Promise<RoomsWire<RoomView>>
  readonly leave: (roomId: string) => Promise<RoomsWire<true>>
  /** This account's username; null when signed out. */
  readonly self: () => string | null
  /** One call on one of this account's machines (main/zoom-fleet.ts · callMachine). */
  readonly ownerCall: (deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<RoomCallAnswer>
  readonly guest: GuestClient
  readonly push: (event: ChatEvent) => void
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}


export interface RoomChat {
  /** Every room this account is in, its own and others', each with its role (30 s fresh). */
  rooms(): Promise<ChatAnswer<readonly RoomRow[]>>
  /** The room's info and its messages after `after` (all of them from 0). */
  room(deviceId: unknown, after?: unknown): Promise<ChatAnswer<ChatRoomRead>>
  post(deviceId: unknown, text: unknown): Promise<ChatAnswer<RoomMessage>>
  send(deviceId: unknown, text: unknown): Promise<ChatAnswer<RoomMessage>>
  action(deviceId: unknown, raw: unknown): Promise<ChatAnswer<RoomMessage>>
  /** Start (after ≥ 0) or stop (after null) a window's watch of one room. */
  watch(deviceId: unknown, after: unknown): Promise<boolean>
  share(deviceId: unknown, typed: unknown): Promise<ChatAnswer<readonly string[]>>
  leave(deviceId: unknown): Promise<ChatAnswer<true>>
  /**
   * One call into a room this account is in, the owner's way or a member's
   * (room-cards-client.ts asks its cards this way). Null: no such room for it.
   */
  reach(deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>): Promise<RoomCallAnswer | null>
  /**
   * Room collaboration, the OWNER's switch (main/room/room-collab.ts), over the
   * owner's own call line only: a member's place is refused here before any
   * call, and the sandbox refuses a guest pass on this route anyway.
   */
  collab(deviceId: unknown, on: unknown, ack: unknown): Promise<ChatAnswer<CollabNow>>
  stopAll(): void
}

/** How long the rooms list is trusted for. */
export const ROOMS_FRESH_MS = 30_000
/** How often the owner's line asks for new messages (a machine call answers once). */
export const OWNER_POLL_MS = 2_500
/** The most pages one read walks: 1000 messages. */
const PAGES_MAX = 5
const PAGE = 200
const RETRY_FIRST_MS = 2_000
const RETRY_MOST_MS = 30_000
/** The least time between two asks of the registry whether a turned-away member is still on the Room. */
const MEMBER_CHECK_MS = 5_000

const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/
const deviceOf = (value: unknown): string | null => (typeof value === 'string' && DEVICE_ID.test(value) ? value : null)
const textOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' && value.length <= ROOM_TEXT_MAX ? value : null)
const afterOf = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null)

interface Place {
  readonly role: ChatRole
  readonly room: RoomView
}

/** A wait that never holds a node process open (unref where the timer has one; a page's has none). */
const defaultSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    const timer: unknown = setTimeout(resolve, ms)
    ;(timer as { unref?: () => void }).unref?.()
  })

/** A registry room as this account's row: its own (the owner alone included), a member's, or none. */
export function rowOf(room: RoomView, self: string): RoomRow[] {
  const role: ChatRole | null = room.account === self ? 'owner' : room.members.some((one) => one.username === self) ? 'member' : null
  if (role === null) return []
  const others = room.members.filter((one) => one.username !== room.account).map((one) => ({ username: one.username, role: 'member' as const }))
  return [{ deviceId: room.deviceId, roomId: room.id, owner: room.account, workspace: room.workspace, state: room.state, role, members: [{ username: room.account, role: 'owner' }, ...others] }]
}

export function createRoomChat(deps: RoomChatDeps): RoomChat {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  let held: { readonly at: number; readonly rooms: readonly RoomView[] } | null = null
  let watching = new Map<string, () => void>()
  /** Sandboxes this account was a member on, this session: one it is no longer on was a removal, not "no room". */
  let wasMember = new Set<string>()
  let checkedAt = 0

  const roomsNow = async (fresh = false): Promise<readonly RoomView[] | null> => {
    if (!fresh && held !== null && now() - held.at < ROOMS_FRESH_MS) return held.rooms
    const read = await deps.rooms().catch(() => null)
    if (read === null || !read.ok) return held?.rooms ?? null
    held = { at: now(), rooms: read.value }
    return read.value
  }

  /** Whose room this sandbox has, and this account's place in it; null when it has none this account is in. */
  const placeOf = async (deviceId: string): Promise<Place | null> => {
    const self = deps.self()
    if (self === null) return null
    const find = (rooms: readonly RoomView[] | null): RoomView | null => rooms?.find((one) => one.deviceId === deviceId) ?? null
    const room = find(await roomsNow()) ?? find(await roomsNow(true))
    if (room === null) return null
    if (room.account === self) return { role: 'owner', room }
    if (!room.members.some((one) => one.username === self)) return null
    if (!wasMember.has(deviceId)) wasMember = new Set([...wasMember, deviceId])
    return { role: 'member', room }
  }

  /** No longer this account's Room to be in: taken off it (or it was handed over without them). */
  const REMOVED: RoomCallAnswer = { status: 403, body: { error: 'not_member' } }

  /**
   * IS THE MEMBER STILL ON IT? Asked of the registry when a member's call is turned away in a way
   * that does not say why: the relay answers an account that is no longer a guest exactly as it
   * answers anything not theirs (404 `not_found`), and a pass that can no longer be minted is no
   * answer at all (0). At most every few seconds, so a member who is offline does not ask it per call.
   */
  const stillMember = async (deviceId: string): Promise<boolean> => {
    const at = now()
    if (at - checkedAt >= MEMBER_CHECK_MS) {
      checkedAt = at
      await roomsNow(true)
    }
    return (await placeOf(deviceId)) !== null
  }
  const unsaid = (answer: RoomCallAnswer): boolean => answer.status === 0 || (answer.status === 404 && (answer.body as { error?: unknown } | null)?.error === 'not_found')

  const call = async (place: Place, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>): Promise<RoomCallAnswer> => {
    if (place.role === 'owner') return deps.ownerCall(place.room.deviceId, method, route, body).catch(() => ({ status: 0, body: null }))
    const answer: GuestAnswer = await deps.guest.call({ owner: place.room.account, deviceId: place.room.deviceId }, method, route, body).catch(() => ({ status: 0, body: null }))
    if (!unsaid(answer)) return answer
    return (await stillMember(place.room.deviceId)) ? answer : REMOVED
  }

  const messagesAfter = async (place: Place, after: number): Promise<ChatAnswer<RoomMessage[]>> => {
    let last = after
    let all: RoomMessage[] = []
    for (let page = 0; page < PAGES_MAX; page++) {
      const answer = await call(place, 'GET', `api/room/messages?after=${last}`)
      if (answer.status !== 200) return page === 0 ? { ok: false, error: chatErrorOf(answer.status, answer.body) } : { ok: true, value: all }
      const got = chatMessagesOf(answer.body).filter((one) => one.id > last)
      all = [...all, ...got]
      if (got.length < PAGE) break
      last = got[got.length - 1].id
    }
    return { ok: true, value: all }
  }

  const say = async (deviceId: unknown, text: unknown, wantsAgent: boolean): Promise<ChatAnswer<RoomMessage>> => {
    const device = deviceOf(deviceId)
    const words = textOf(text)
    if (device === null) return { ok: false, error: 'no_room' }
    if (words === null || mentionsAgent(words) !== wantsAgent) return { ok: false, error: 'bad_text' }
    const place = await placeOf(device)
    if (place === null) return { ok: false, error: 'removed' }
    if (place.room.state === 'ended') return { ok: false, error: 'room_ended' }
    const answer = await call(place, 'POST', 'api/room/messages', { text: words })
    if (answer.status !== 201 && answer.status !== 200) return { ok: false, error: chatErrorOf(answer.status, answer.body) }
    const message = sentMessageOf(answer.body)
    return message ? { ok: true, value: message } : { ok: false, error: 'failed' }
  }

  /** One room's new messages, held open: polled on the owner's line, streamed on a guest's. */
  const open = (place: Place, from: number): (() => void) => {
    const deviceId = place.room.deviceId
    let stopped = false
    let last = from
    if (place.role === 'owner') {
      const tick = async (): Promise<void> => {
        if (stopped) return
        const read = await messagesAfter(place, last)
        if (stopped) return
        if (!read.ok) {
          deps.push({ deviceId, error: read.error })
        } else if (read.value.length > 0) {
          last = read.value[read.value.length - 1].id
          deps.push({ deviceId, messages: read.value })
        }
        await sleep(OWNER_POLL_MS)
        void tick()
      }
      void tick()
      return () => {
        stopped = true
      }
    }
    let stop: (() => void) | null = null
    let wait = RETRY_FIRST_MS
    const stream = (): void => {
      if (stopped) return
      stop = deps.guest.stream(
        { owner: place.room.account, deviceId },
        last,
        (message) => {
          last = Math.max(last, message.id)
          wait = RETRY_FIRST_MS
          deps.push({ deviceId, messages: [message] })
        },
        (status) => {
          if (stopped) return
          if (status === 401 || status === 403) {
            deps.push({ deviceId, error: chatErrorOf(status, null) })
            return
          }
          if (status === 404) {
            // The relay's 404 is its word for "not yours": the registry says whether that means taken off the Room.
            void stillMember(deviceId).then((still) => {
              if (!stopped) deps.push({ deviceId, error: still ? chatErrorOf(status, null) : 'removed' })
            })
            return
          }
          void sleep(wait).then(stream)
          wait = Math.min(wait * 2, RETRY_MOST_MS)
        }
      )
    }
    stream()
    return () => {
      stopped = true
      stop?.()
    }
  }

  const unwatch = (deviceId: string): void => {
    watching.get(deviceId)?.()
    watching = new Map([...watching].filter(([one]) => one !== deviceId))
  }

  return {
    rooms: async () => {
      const self = deps.self()
      if (self === null) return { ok: false, error: 'removed' }
      const rooms = await roomsNow()
      if (rooms === null) return { ok: false, error: 'offline' }
      return { ok: true, value: rooms.flatMap((one) => rowOf(one, self)) }
    },
    room: async (deviceId, after) => {
      const device = deviceOf(deviceId)
      if (device === null) return { ok: false, error: 'no_room' }
      const place = await placeOf(device)
      if (place === null) return { ok: false, error: wasMember.has(device) ? 'removed' : 'no_room' }
      const info = await call(place, 'GET', 'api/room')
      if (info.status !== 200) return { ok: false, error: chatErrorOf(info.status, info.body) }
      const parsed: ChatRoomNow | null = chatRoomOf(info.body, { role: place.role, roomId: place.room.id, deviceId: device })
      if (parsed === null) return { ok: false, error: 'failed' }
      // Who is in it is the registry's word, held here already: the sandbox shows a list up to a minute old
      // (main/room/room-members.ts · MEMBERS_SHOW_MS), so right after a removal it still named who was gone.
      const listed = rowOf(place.room, deps.self() ?? '')[0]?.members ?? parsed.members
      // The registry ends a room with its sandbox; the sandbox may not have heard yet.
      const self = deps.self()
      const room: ChatRoomNow = { ...parsed, members: listed, ...(self === null ? {} : { me: self }), ...(place.room.state === 'ended' ? { state: 'ended' as const } : {}) }
      const messages = await messagesAfter(place, afterOf(after) ?? 0)
      return { ok: true, value: { room, messages: messages.ok ? messages.value : [] } }
    },
    post: (deviceId, text) => say(deviceId, text, false),
    send: (deviceId, text) => say(deviceId, text, true),
    action: async (deviceId, raw) => {
      const device = deviceOf(deviceId)
      const action = parseRoomAction(raw)
      if (device === null) return { ok: false, error: 'no_room' }
      if (action === null) return { ok: false, error: 'bad_text' }
      const place = await placeOf(device)
      if (place === null) return { ok: false, error: 'removed' }
      if (place.room.state === 'ended') return { ok: false, error: 'room_ended' }
      const answer = await call(place, 'POST', 'api/room/messages', { action })
      if (answer.status !== 201 && answer.status !== 200) return { ok: false, error: chatErrorOf(answer.status, answer.body) }
      const message = sentMessageOf(answer.body)
      return message ? { ok: true, value: message } : { ok: false, error: 'failed' }
    },
    watch: async (deviceId, after) => {
      const device = deviceOf(deviceId)
      if (device === null) return false
      unwatch(device)
      const from = afterOf(after)
      if (from === null) return true
      const place = await placeOf(device)
      if (place === null) return false
      watching = new Map([...watching, [device, open(place, from)]])
      return true
    },
    share: async (deviceId, typed) => {
      const device = deviceOf(deviceId)
      if (device === null) return { ok: false, error: 'no_room' }
      const names = membersOf(typed)
      if (names === null) return { ok: false, error: 'bad_text' }
      const place = await placeOf(device)
      if (place === null || place.role !== 'owner') return { ok: false, error: 'removed' }
      const answer = await deps.share(place.room.id, names).catch(() => null)
      if (answer === null) return { ok: false, error: 'offline' }
      if (!answer.ok) return { ok: false, error: chatErrorOf(answer.error === 'offline' ? 0 : 400, { error: answer.error }) }
      held = null
      return { ok: true, value: answer.value.members.filter((one) => one.role === 'member').map((one) => one.username) }
    },
    leave: async (deviceId) => {
      const device = deviceOf(deviceId)
      if (device === null) return { ok: false, error: 'no_room' }
      const place = await placeOf(device)
      if (place === null) return { ok: true, value: true }
      if (place.role === 'owner') return { ok: false, error: 'failed' }
      const answer = await deps.leave(place.room.id).catch(() => null)
      if (answer === null || !answer.ok) return { ok: false, error: answer?.ok === false && answer.error !== 'offline' ? 'failed' : 'offline' }
      unwatch(device)
      held = null
      return { ok: true, value: true }
    },
    collab: async (deviceId, on, ack) => {
      const device = deviceOf(deviceId)
      if (device === null) return { ok: false, error: 'no_room' }
      const place = await placeOf(device)
      if (place === null || place.role !== 'owner') return { ok: false, error: 'removed' }
      const answer =
        on === undefined
          ? await call(place, 'GET', 'api/room/collab')
          : typeof on === 'boolean'
            ? await call(place, 'POST', 'api/room/collab', { on, ...(typeof ack === 'string' ? { ack } : {}) })
            : null
      if (answer === null) return { ok: false, error: 'bad_text' }
      if (answer.status !== 200) return { ok: false, error: chatErrorOf(answer.status, answer.body) }
      const now = collabNowOf(answer.body)
      return now === null ? { ok: false, error: 'failed' } : { ok: true, value: now }
    },
    reach: async (deviceId, method, route, body) => {
      const device = deviceOf(deviceId)
      const place = device === null ? null : await placeOf(device)
      if (place === null) return device !== null && wasMember.has(device) ? REMOVED : null
      return call(place, method, route, body)
    },
    stopAll: () => {
      for (const stop of watching.values()) stop()
      watching = new Map()
    }
  }
}
