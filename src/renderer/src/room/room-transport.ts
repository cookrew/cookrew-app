import type { CookrewApi } from '../api'
import { parseRoomMessage, parseRoomMessages, type RoomMessage } from '../../../shared/room'
import { roomNowOf, type RoomNow } from './room-here'

/**
 * ONE ROOM VIEW, TWO WAYS IN (S6). The owner reaches the sandbox through the
 * machine call path (shared/remote-machine-calls.ts: api/room…), and asks for
 * new messages every few seconds because a call answers once. A guest reaches
 * it through main's guest client (room:* IPC), which holds the pass and the
 * device key and pushes new messages as they are said.
 */

export type RoomApi = Pick<CookrewApi, 'callMachine' | 'roomOpen' | 'roomMessages' | 'roomSend' | 'roomDiff' | 'roomWatch' | 'roomUnwatch' | 'onRoomEvent'>

export type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string; readonly gone: boolean }

export interface RoomTransport {
  readonly key: string
  info(): Promise<Read<RoomNow>>
  messages(after: number): Promise<Read<readonly RoomMessage[]>>
  send(text: string): Promise<Read<RoomMessage | null>>
  diff(): Promise<Read<{ text: string; truncated: boolean }>>
  /** New messages after `after` as they come; `onGone` when the room will not have this person any more. */
  watch(after: number, onMessages: (messages: readonly RoomMessage[]) => void, onGone: (why: string) => void): () => void
}

export const ROOM_COPY = {
  gone: 'You are not a member of this room any more.',
  missing: 'This sandbox has no room.',
  unreachable: 'The room could not be reached just now.',
  busy: 'Too many messages. Wait a minute.',
  failed: 'That did not work. Try again.'
} as const

export type Answer = { status: number; body?: unknown } | null | undefined

/** What a status means to the person looking at the room. */
export function readOf<T>(answer: Answer, parse: (body: unknown) => T | null): Read<T> {
  const status = answer?.status ?? 0
  if (status === 401 || status === 403) return { ok: false, why: ROOM_COPY.gone, gone: true }
  if (status === 404) return { ok: false, why: ROOM_COPY.missing, gone: true }
  if (status === 0) return { ok: false, why: ROOM_COPY.unreachable, gone: false }
  if (status === 429) return { ok: false, why: ROOM_COPY.busy, gone: false }
  const said = answer && typeof answer.body === 'object' && answer.body !== null ? (answer.body as { error?: unknown }).error : undefined
  if (status >= 400) return { ok: false, why: typeof said === 'string' && said !== '' ? said : ROOM_COPY.failed, gone: false }
  const value = parse(answer?.body)
  return value === null ? { ok: false, why: ROOM_COPY.failed, gone: false } : { ok: true, value }
}

const sentOf = (body: unknown): RoomMessage | null => (typeof body === 'object' && body !== null ? parseRoomMessage((body as { message?: unknown }).message) : null)
const diffOf = (body: unknown): { text: string; truncated: boolean } | null => {
  if (typeof body !== 'object' || body === null) return null
  const { text, truncated } = body as { text?: unknown; truncated?: unknown }
  return typeof text === 'string' ? { text, truncated: truncated === true } : null
}

/** How often the owner's view asks for new messages. */
export const OWNER_POLL_MS = 2_500

/** One call into the sandbox's room routes, however this surface reaches it. Null or status 0: nothing answered. */
export type RoomCall = (method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<Answer>

export function ownerTransport(api: RoomApi, deviceId: string, every = OWNER_POLL_MS): RoomTransport {
  const call: RoomCall = (method, route, body) => (api.callMachine ? api.callMachine(deviceId, method, route, body).catch(() => null) : Promise.resolve(null))
  return callTransport(`owner/${deviceId}`, call, every)
}

/**
 * A room reached by asking (no pushed stream): the owner's machine call path on
 * both ends, and the console's guest calls through the relay. New messages are
 * asked for every few seconds.
 */
export function callTransport(key: string, asked: RoomCall, every = OWNER_POLL_MS): RoomTransport {
  const call: RoomCall = (method, route, body) => asked(method, route, body).catch(() => null)
  const messages = async (after: number): Promise<Read<readonly RoomMessage[]>> => readOf(await call('GET', `api/room/messages?after=${after}`), parseRoomMessages)
  return {
    key,
    info: async () => readOf(await call('GET', 'api/room'), roomNowOf),
    messages,
    send: async (text) => readOf(await call('POST', 'api/room/messages', { text }), sentOf),
    diff: async () => readOf(await call('GET', 'api/room/diff'), diffOf),
    watch: (after, onMessages, onGone) => {
      let last = after
      let stopped = false
      const tick = async (): Promise<void> => {
        const read = await messages(last)
        if (stopped) return
        if (!read.ok) {
          if (read.gone) onGone(read.why)
          return
        }
        if (read.value.length > 0) {
          last = read.value[read.value.length - 1].id
          onMessages(read.value)
        }
      }
      const timer = setInterval(() => void tick(), every)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    }
  }
}

export function guestTransport(api: RoomApi, owner: string, deviceId: string): RoomTransport {
  const none = Promise.resolve<Answer>(null)
  return {
    key: `guest/${owner}/${deviceId}`,
    info: async () => readOf(await (api.roomOpen?.(owner, deviceId).catch(() => null) ?? none), roomNowOf),
    messages: async (after) => readOf(await (api.roomMessages?.(owner, deviceId, after).catch(() => null) ?? none), parseRoomMessages),
    send: async (text) => readOf(await (api.roomSend?.(owner, deviceId, text).catch(() => null) ?? none), sentOf),
    diff: async () => readOf(await (api.roomDiff?.(owner, deviceId).catch(() => null) ?? none), diffOf),
    watch: (after, onMessages, onGone) => {
      const off = api.onRoomEvent?.((raw) => {
        const event = raw as { owner?: unknown; deviceId?: unknown; messages?: unknown; ended?: unknown }
        if (event.owner !== owner || event.deviceId !== deviceId) return
        if (typeof event.ended === 'number') onGone(event.ended === 404 ? ROOM_COPY.missing : ROOM_COPY.gone)
        const messages = parseRoomMessages({ messages: event.messages })
        if (messages.length > 0) onMessages(messages)
      })
      void api.roomWatch?.(owner, deviceId, after)
      return () => {
        off?.()
        void api.roomUnwatch?.(owner, deviceId)
      }
    }
  }
}

/** Messages merged by id, oldest first: a page and a pushed message may both bring one. */
export function mergeMessages(held: readonly RoomMessage[], more: readonly RoomMessage[]): readonly RoomMessage[] {
  if (more.length === 0) return held
  const byId = new Map(held.map((one) => [one.id, one]))
  for (const one of more) byId.set(one.id, one)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

/** Two letters for a chip. */
export function initialsOf(username: string): string {
  const letters = username.replace(/^@/, '').replace(/[^a-z0-9]/gi, '')
  return (letters.slice(0, 2) || '?').toUpperCase()
}
