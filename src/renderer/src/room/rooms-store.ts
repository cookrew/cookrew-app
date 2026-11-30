import type { RoomView } from '../../../shared/rooms'
import type { RoomMessage } from '../../../shared/room'
import { diffFiles } from './room-here'
import type { RoomsTransport } from './rooms-transport'

/**
 * THE ACCOUNT'S ROOMS, AS THE DEVICES VIEW HOLDS THEM: the list from the
 * registry, read again every minute while it is on screen, and for each open
 * room a GLANCE from its sandbox (the newest line, how many files changed, who
 * is there, who the agent works for) for the sandbox card and Rooms you're in.
 *
 * A glance asks the sandbox's info every minute, and its diff only the first
 * time and when the room has said something since (the agent's changes come
 * with its replies). At most GLANCE_MAX rooms are glanced: past that a room is
 * listed without its line.
 */

export interface RoomGlance {
  readonly last: RoomMessage | null
  /** Files changed in the workspace; null before it was read, or when it could not be. */
  readonly changes: number | null
  readonly present: readonly string[]
  readonly workingFor: string | null
}

export interface RoomsState {
  readonly rooms: readonly RoomView[]
  readonly loaded: boolean
  readonly problem: string | null
  readonly glances: Readonly<Record<string, RoomGlance>>
}

export interface RoomsStore {
  get(): RoomsState
  subscribe(listener: () => void): () => void
  refresh(): Promise<void>
  /** Read now and every `every` ms until the returned stop. */
  watch(): () => void
  /** The owner's whole member list; the problem's sentence, or null when it was taken. */
  share(roomId: string, usernames: readonly string[]): Promise<string | null>
  transfer(roomId: string, username: string): Promise<string | null>
  leave(roomId: string): Promise<string | null>
  /** The room with this sandbox device, if the account has one there. */
  roomOn(deviceId: string): RoomView | null
}

export const ROOMS_READ_EVERY_MS = 60_000
export const GLANCE_MAX = 8

const EMPTY: RoomsState = { rooms: [], loaded: false, problem: null, glances: {} }

export function createRoomsStore(transport: RoomsTransport, me: string, every = ROOMS_READ_EVERY_MS): RoomsStore {
  let state = EMPTY
  let listeners: ReadonlySet<() => void> = new Set()
  /** The lastMessageAt each room's diff was read at: read again only when it moved. */
  let diffedAt: Readonly<Record<string, number>> = {}
  const set = (next: RoomsState): void => {
    state = next
    for (const listener of listeners) listener()
  }
  const withRoom = (room: RoomView): readonly RoomView[] => state.rooms.map((one) => (one.id === room.id ? room : one))

  const glance = async (room: RoomView): Promise<void> => {
    const inside = transport.inside(room, me)
    const info = await inside.info()
    const before = state.glances[room.id]
    let changes = before?.changes ?? null
    if (diffedAt[room.id] !== room.lastMessageAt || changes === null) {
      const diff = await inside.diff()
      if (diff.ok) {
        changes = diffFiles(diff.value.text).length
        diffedAt = { ...diffedAt, [room.id]: room.lastMessageAt }
      }
    }
    if (!info.ok && changes === null) return
    const next: RoomGlance = info.ok
      ? { last: info.value.last, changes, present: info.value.here.present, workingFor: info.value.here.workingFor }
      : { last: before?.last ?? null, changes, present: [], workingFor: null }
    set({ ...state, glances: { ...state.glances, [room.id]: next } })
  }

  const refresh = async (): Promise<void> => {
    const answer = await transport.list()
    if (!answer.ok) return set({ ...state, loaded: true, problem: answer.why })
    set({ ...state, rooms: answer.value, loaded: true, problem: null })
    await Promise.all(answer.value.filter((room) => room.state === 'open').slice(0, GLANCE_MAX).map((room) => glance(room).catch(() => undefined)))
  }

  const changed = async (asked: Promise<{ ok: true; value: RoomView } | { ok: false; why: string }>): Promise<string | null> => {
    const answer = await asked
    if (!answer.ok) return answer.why
    set({ ...state, rooms: withRoom(answer.value), problem: null })
    return null
  }

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners = new Set([...listeners, listener])
      return () => {
        listeners = new Set([...listeners].filter((one) => one !== listener))
      }
    },
    refresh,
    watch: () => {
      void refresh()
      const timer = setInterval(() => void refresh(), every)
      return () => clearInterval(timer)
    },
    share: (roomId, usernames) => changed(transport.share(roomId, usernames)),
    transfer: (roomId, username) => changed(transport.transfer(roomId, username)),
    leave: async (roomId) => {
      const answer = await transport.leave(roomId)
      if (!answer.ok) return answer.why
      set({ ...state, rooms: state.rooms.filter((one) => one.id !== roomId) })
      return null
    },
    roomOn: (deviceId) => state.rooms.find((one) => one.deviceId === deviceId && one.account === me) ?? null
  }
}
