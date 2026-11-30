import { GUEST_PROOF_HEADER, guestProofMessage, isRoomRoute, ROOM_USERNAME } from '../../../shared/room'
import { parseRoomView, parseRoomViews, type RoomView } from '../../../shared/rooms'
import { isRoomId, leftOf, membersOf, roomsWireOf } from '../../../shared/rooms-answer'
import { callTransport, type Answer, type RoomCall } from '../room/room-transport'
import { roomsAnswerOf, type RoomsAnswer, type RoomsTransport } from '../room/rooms-transport'
import type { ConsoleSession, RegistryCall } from './console-session'

/**
 * THE CONSOLE'S ROOMS (redesign 2026-11-30): the same RoomsTransport the
 * desktop hands the rooms surface, over this page's own ways out.
 *
 *   the list and the owner's changes   the registry, with this page's session
 *                                      (its allow-list: GET /v2/me/rooms, PUT
 *                                      /v2/rooms/:id/members|owner, DELETE
 *                                      /v2/rooms/:id/members/me)
 *   into a room of this account        its machine call path through the relay
 *                                      (relay-machine-call.ts), as the desktop's owner
 *   into another account's room        the relay with a guest pass and a proof of
 *                                      this browser's device key, as the desktop's
 *                                      guest client does from main (room/guest-client.ts)
 *
 * The pass and the key's signatures never leave this module: the views are
 * answered messages.
 */

export type MachineCall = (deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<Answer>

export interface ConsoleRoomsDeps {
  readonly registry: RegistryCall
  readonly session: Pick<ConsoleSession, 'fresh' | 'refused'>
  /** This account's own machine, through the relay. */
  readonly machineCall: MachineCall
  /** Another account's sandbox, as a guest; absent where this page cannot be one. */
  readonly guestCall?: (account: string, deviceId: string) => RoomCall
}

const NOT_A_ROOM = { ok: false as const, error: 'not_found' }

export function consoleRooms(deps: ConsoleRoomsDeps): RoomsTransport {
  const ask = async <T,>(method: 'GET' | 'PUT' | 'DELETE', path: string, body: unknown, parse: (body: unknown) => T | null): Promise<RoomsAnswer<T>> => {
    const token = await deps.session.fresh().catch(() => null)
    if (token === null) return roomsAnswerOf<T>({ ok: false, error: 'session-expired' })
    const answer = await deps.registry(method, path, body, { authorization: `Bearer ${token}` })
    if (answer.status === 401) void deps.session.refused()
    return roomsAnswerOf(roomsWireOf(answer.status, answer.body, parse))
  }
  const room = (roomId: string): string => `/v2/rooms/${encodeURIComponent(roomId)}`
  const noGuest: RoomCall = async () => null
  return {
    list: () => ask('GET', '/v2/me/rooms', undefined, parseRoomViews),
    share: async (roomId, usernames) => {
      if (!isRoomId(roomId)) return roomsAnswerOf<RoomView>(NOT_A_ROOM)
      const names = membersOf(usernames)
      if (names === null) return roomsAnswerOf<RoomView>({ ok: false, error: 'bad_members' })
      return ask('PUT', `${room(roomId)}/members`, { usernames: names }, parseRoomView)
    },
    transfer: async (roomId, username) => {
      if (!isRoomId(roomId)) return roomsAnswerOf<RoomView>(NOT_A_ROOM)
      const name = username.trim().replace(/^@/, '').toLowerCase()
      if (!ROOM_USERNAME.test(name)) return roomsAnswerOf<RoomView>({ ok: false, error: 'not_member' })
      return ask('PUT', `${room(roomId)}/owner`, { username: name }, parseRoomView)
    },
    leave: async (roomId) => (isRoomId(roomId) ? ask('DELETE', `${room(roomId)}/members/me`, undefined, leftOf) : roomsAnswerOf<true>(NOT_A_ROOM)),
    inside: (view, me) =>
      view.account === me
        ? callTransport(`owner/${view.deviceId}`, (method, route, body) => deps.machineCall(view.deviceId, method, route, body))
        : callTransport(`guest/${view.account}/${view.deviceId}`, deps.guestCall ? deps.guestCall(view.account, view.deviceId) : noGuest)
  }
}

/* ── a guest from this browser ───────────────────────────────────────────── */

export interface GuestDevice {
  readonly jwk: Record<string, string>
  readonly sign: (bytes: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>
}

export interface ConsoleGuestDeps {
  /** A ten-minute pass into one room (POST /v2/guest-pass with this page's session); null when refused. */
  readonly mint: (account: string, deviceId: string) => Promise<{ pass: string; exp: number } | null>
  /** This browser's device key; null when it has none. */
  readonly device: () => Promise<GuestDevice | null>
  /** The machine's address on the relay (machine-scope.ts · machineBaseOf). */
  readonly base: (deviceId: string) => string | null
  /** The relay's own header: the account session (machine-scope.ts · relayHeadersFor). */
  readonly headers: () => Record<string, string>
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>
  readonly now?: () => number
}

/** A pass is used for this long, then a new one is asked for (it lives ten minutes). */
export const GUEST_PASS_REFRESH_MS = 8 * 60_000
const PASS_MARGIN_MS = 60_000
const ANSWER_MAX = 3 * 1024 * 1024

const encoder = new TextEncoder()
const b64u = (bytes: Uint8Array): string => {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const publicPart = (jwk: Record<string, string>): Record<string, string> =>
  Object.fromEntries(['kty', 'crv', 'x', 'y'].flatMap((name) => (typeof jwk[name] === 'string' ? [[name, jwk[name]]] : [])))

/** The registry's answer to a pass request, or null. */
export const passOf = (answer: { status: number; body?: unknown }): { pass: string; exp: number } | null => {
  if (answer.status < 200 || answer.status >= 300 || typeof answer.body !== 'object' || answer.body === null) return null
  const { pass, exp } = answer.body as { pass?: unknown; exp?: unknown }
  return typeof pass === 'string' && pass !== '' && typeof exp === 'number' ? { pass, exp } : null
}

export function consoleGuestCalls(deps: ConsoleGuestDeps): (account: string, deviceId: string) => RoomCall {
  const now = deps.now ?? Date.now
  let passes: Readonly<Record<string, { pass: string; exp: number; at: number }>> = {}
  let lastAt = 0
  const passFor = async (key: string, account: string, deviceId: string, fresh: boolean): Promise<string | null> => {
    const held = passes[key]
    const at = now()
    if (!fresh && held && at - held.at < GUEST_PASS_REFRESH_MS && held.exp - at > PASS_MARGIN_MS) return held.pass
    const minted = await deps.mint(account, deviceId).catch(() => null)
    if (minted === null) {
      passes = Object.fromEntries(Object.entries(passes).filter(([one]) => one !== key))
      return null
    }
    passes = { ...passes, [key]: { ...minted, at: now() } }
    return minted.pass
  }
  /** `<ms>.<public jwk>.<signature>` over `cookrew-guest/1 <METHOD> /<route> <ms>`: every proof a new moment. */
  const proofOf = async (method: string, route: string): Promise<string | null> => {
    const device = await deps.device().catch(() => null)
    if (device === null) return null
    const at = Math.max(now(), lastAt + 1)
    lastAt = at
    const sig = await device.sign(encoder.encode(guestProofMessage(method, `/${route}`, at))).catch(() => null)
    if (sig === null) return null
    return `${at}.${b64u(encoder.encode(JSON.stringify(publicPart(device.jwk))))}.${b64u(new Uint8Array(sig))}`
  }
  return (account, deviceId) => {
    const key = `${account}/${deviceId}`
    const send = async (method: 'GET' | 'POST', route: string, body: string | undefined, fresh: boolean): Promise<Response | null> => {
      const base = deps.base(deviceId)
      const pass = await passFor(key, account, deviceId, fresh)
      const proof = await proofOf(method, route)
      if (base === null || pass === null || proof === null) return null
      return deps
        .fetch(`${base}/${route}`, {
          method,
          headers: { ...deps.headers(), authorization: `Bearer ${pass}`, [GUEST_PROOF_HEADER]: proof, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
          ...(body !== undefined ? { body } : {})
        })
        .catch(() => null)
    }
    return async (method, route, body) => {
      if (!isRoomRoute(route) || !ROOM_USERNAME.test(account)) return null
      const text = body === undefined ? undefined : JSON.stringify(body)
      let response = await send(method, route, text, false)
      // The room said 401: one new pass and one more try; a second 401 is the answer.
      if (response !== null && response.status === 401) response = await send(method, route, text, true)
      if (response === null) return null
      const said = Number(response.headers.get('content-length'))
      if (Number.isFinite(said) && said > ANSWER_MAX) return { status: response.status, body: null }
      const raw = await response.text().catch(() => '')
      try {
        return { status: response.status, body: raw === '' || raw.length > ANSWER_MAX ? null : (JSON.parse(raw) as unknown) }
      } catch {
        return { status: response.status, body: null }
      }
    }
  }
}
