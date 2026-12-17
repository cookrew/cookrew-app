import type { AccountResult } from '../../../shared/account-v2'
import { machineRelayPath, relayAtOneAddress, RELAY_SESSION_HEADER } from '../../../shared/machine-relay'
import type { ChatEvent } from '../../../shared/room-chat'
import { createRoomCardsClient, type RoomCardsClient } from '../../../shared/room-cards-client'
import { createRoomChat, type RoomChat } from '../../../shared/room-chat-client'
import { createGuestClient, type GuestClient } from '../../../shared/room-guest-client'
import { parseRoomViews, type RoomView } from '../../../shared/rooms'
import { leftOf, roomsWireOf, type RoomsWire } from '../../../shared/rooms-answer'
import type { CookrewApi } from '../api'
import { CROSS_ORIGIN_NO_COOKIE } from '../data-plane'
import type { RegistryCall } from './console-session'

/**
 * A ROOM'S MEMBER, ON THE CONSOLE (owner 2026-12-05: "the member on the console
 * and on the desktop have the same experience"). The desktop's member view
 * (room-chat/MemberRoomView.tsx) asks its main process for the room; the
 * console has none, so this page is the member's device and runs the very
 * same clients main runs (shared/room-guest-client.ts, room-chat-client.ts,
 * room-cards-client.ts), wired to what a page has:
 *
 *   the pass    POST /v2/guest-pass with this page's session: ten minutes, one
 *               sandbox, bound to this browser's key (registry v2-guests.ts)
 *   the proof   each request signed by that key (device-key.ts: P-256,
 *               non-extractable, so a script can ask it to sign and never take it)
 *   the line    the relay at its one address (shared/machine-relay.ts ·
 *               relayAtOneAddress): one preflight a visit, the session in its
 *               own header, the pass as the bearer the sandbox reads
 *   the rooms   GET /v2/me/rooms, and Leave as DELETE …/members/me
 *
 * The answer is the CookrewApi's own room methods, so the desktop's components
 * draw the console's member Room unchanged. Only a member's: the console's
 * owner reaches their own sandbox as a machine of the account, never here.
 */

export type ConsoleRoomApi = ConsoleRoomChatApi & {
  /**
   * One of a member's routes on that sandbox as it answers, its body unread
   * (shared/room-guest-client.ts · fetch): how the member's app reads the
   * room's canvas, on this page's line and pass (room-scope.ts).
   */
  readonly guestFetch: GuestClient['fetch']
}

type ConsoleRoomChatApi = Pick<
  CookrewApi,
  | 'chatRooms'
  | 'chatRoom'
  | 'chatPost'
  | 'chatSend'
  | 'chatAction'
  | 'chatWatch'
  | 'onChatEvent'
  | 'chatLeave'
  | 'chatCards'
  | 'chatCardThumb'
  | 'chatCardNote'
  | 'chatCardWriteNote'
  | 'chatCardNewNote'
  | 'chatCardBrowse'
>

/** This browser's key, as device-key.ts holds it: its public half, and a signature over bytes (P-256: r‖s). */
export interface ConsoleRoomKey {
  readonly jwk: Record<string, string>
  readonly sign: (bytes: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>
}

export interface ConsoleRoomDeps {
  readonly apiOrigin: string
  readonly registry: RegistryCall
  readonly session: {
    /** A token good for a while yet; null when signed out. */
    readonly fresh: () => Promise<string | null>
    /** The registry refused the token. */
    readonly refused: () => void
    /** Who is signed in here; null when nobody. */
    readonly username: () => string | null
  }
  readonly device: () => Promise<ConsoleRoomKey>
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

/** A registry or relay call that never answers is one that did not answer. A room's stream is the one call that stays open. */
const ANSWER_MS = 20_000

const encoder = new TextEncoder()

/** The caller's signal, and a deadline beside it: whichever ends first ends the call. */
function withDeadline(caller: AbortSignal | null | undefined, ms: number): AbortSignal {
  const deadline = AbortSignal.timeout(ms)
  if (!caller) return deadline
  const both = new AbortController()
  const end = (signal: AbortSignal): void => {
    if (!both.signal.aborted) both.abort(signal.reason)
  }
  for (const one of [caller, deadline]) {
    if (one.aborted) end(one)
    else one.addEventListener('abort', () => end(one), { once: true })
  }
  return both.signal
}

function base64url(buffer: ArrayBuffer): string {
  let binary = ''
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function createConsoleRoomApi(deps: ConsoleRoomDeps): ConsoleRoomApi {
  const send = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const listeners = new Set<(event: unknown) => void>()

  /** One registry call with this page's session; a refused token is said to the session. */
  const authed = async (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<{ status: number; body: unknown }> => {
    const token = await deps.session.fresh()
    if (token === null) return { status: 401, body: null }
    const answer = await deps.registry(method, path, body, { authorization: `Bearer ${token}` })
    if (answer.status === 401) deps.session.refused()
    return answer
  }

  const rooms = async (): Promise<RoomsWire<RoomView[]>> => {
    const answer = await authed('GET', '/v2/me/rooms')
    return roomsWireOf(answer.status, answer.body, parseRoomViews)
  }

  const mintPass = async (owner: string, deviceId: string): Promise<AccountResult<{ pass: string; exp: number }>> => {
    const answer = await authed('POST', '/v2/guest-pass', { owner, deviceId })
    if (answer.status === 401) return { ok: false, reason: 'session-expired' }
    if (answer.status !== 201 && answer.status !== 200) return { ok: false, reason: answer.status === 429 ? 'rate_limited' : 'denied' }
    const { pass, exp } = (answer.body ?? {}) as { pass?: unknown; exp?: unknown }
    return typeof pass === 'string' && pass !== '' && typeof exp === 'number' ? { ok: true, value: { pass, exp } } : { ok: false, reason: 'denied' }
  }

  /** Down the relay at its one address, this page's session in its own header and nothing a caller passed in its place. */
  const relayed = async (deviceId: string, route: string, init: RequestInit): Promise<{ ok: true; response: Response } | { ok: false; reason: string }> => {
    const path = machineRelayPath(deviceId, route)
    const folded = path === null ? null : relayAtOneAddress(`${deps.apiOrigin}${path}`, deps.apiOrigin)
    if (folded === null) return { ok: false, reason: 'unknown' }
    const token = await deps.session.fresh()
    if (token === null) return { ok: false, reason: 'session-expired' }
    // A stream stays open for as long as its reader wants it: only its reader's own signal ends it.
    const streaming = route.startsWith('api/room/stream') || (new Headers(init.headers).get('accept') ?? '').includes('text/event-stream')
    const signal = streaming ? init.signal : withDeadline(init.signal, ANSWER_MS)
    try {
      const response = await send(folded.url, {
        ...init,
        ...CROSS_ORIGIN_NO_COOKIE,
        ...(signal ? { signal } : {}),
        headers: {
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.headers as Record<string, string> | undefined),
          ...folded.headers,
          // LAST: nothing a caller passed may stand in for the session.
          [RELAY_SESSION_HEADER]: token
        }
      })
      return { ok: true, response }
    } catch {
      return { ok: false, reason: 'offline' }
    }
  }

  let held: { readonly username: string | null; readonly guest: GuestClient; readonly chat: RoomChat; readonly cards: RoomCardsClient } | null = null
  /**
   * ONE ACCOUNT'S LINE AT A TIME: the passes held, the rooms read and the watches open are the
   * account's that is signed in now. Another account signing in on this page starts from nothing,
   * so no pass or room of the last one is ever spent for the next.
   */
  const lineFor = (): { readonly guest: GuestClient; readonly chat: RoomChat; readonly cards: RoomCardsClient } => {
    const username = deps.session.username()
    if (held !== null && held.username === username) return held
    held?.chat.stopAll()
    const guest = createGuestClient({
      publicJwk: async () => (await deps.device().catch(() => null))?.jwk ?? null,
      sign: async (message) => {
        const key = await deps.device().catch(() => null)
        if (key === null) return null
        return base64url(await key.sign(encoder.encode(message)))
      },
      mintPass,
      relayed,
      ...(deps.now ? { now: deps.now } : {})
    })
    const chat = createRoomChat({
      rooms,
      // An owner's acts are the owner's machine's (its own sandbox is a machine of the account there).
      share: async () => ({ ok: false, error: 'not_owner' }),
      leave: async (roomId) => {
        const answer = await authed('DELETE', `/v2/rooms/${encodeURIComponent(roomId)}/members/me`)
        return roomsWireOf(answer.status, answer.body, leftOf)
      },
      self: () => username,
      ownerCall: async () => ({ status: 0, body: null }),
      guest,
      push: (event: ChatEvent) => {
        for (const listener of listeners) listener(event)
      },
      ...(deps.now ? { now: deps.now } : {})
    })
    held = { username, guest, chat, cards: createRoomCardsClient(chat) }
    return held
  }
  const chat = (): RoomChat => lineFor().chat
  const cards = (): RoomCardsClient => lineFor().cards

  return {
    chatRooms: () => chat().rooms(),
    chatRoom: (deviceId, after) => chat().room(deviceId, after),
    chatPost: (deviceId, text) => chat().post(deviceId, text),
    chatAction: (deviceId, action) => chat().action(deviceId, action),
    chatSend: (deviceId, text) => chat().send(deviceId, text),
    chatWatch: (deviceId, after) => chat().watch(deviceId, after),
    onChatEvent: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    chatLeave: (deviceId) => chat().leave(deviceId),
    chatCards: (deviceId) => cards().cards(deviceId),
    chatCardThumb: (deviceId, cardId) => cards().thumb(deviceId, cardId),
    chatCardNote: (deviceId, cardId) => cards().note(deviceId, cardId),
    chatCardWriteNote: (deviceId, cardId, content) => cards().writeNote(deviceId, cardId, content),
    chatCardNewNote: (deviceId, content) => cards().newNote(deviceId, content),
    chatCardBrowse: (deviceId, cardId, action) => cards().browse(deviceId, cardId, action),
    guestFetch: (room, method, route, init) => lineFor().guest.fetch(room, method, route, init)
  }
}
