import type { AccountResult } from './account-v2'
import { boundedJson } from './bounded-read'
import { GUEST_PROOF_HEADER, guestProofMessage, parseRoomMessage, type RoomMessage } from './room'
import { isGuestRoute } from './room-guest-routes'

/**
 * A GUEST IN ANOTHER ACCOUNT'S ROOM (S6), from wherever the member is: the
 * desktop's main process (main/index.ts, its device key in main) or the
 * console's page (renderer/console/console-room-api.ts, its non-extractable
 * WebCrypto key). Pure of both: no node module, no DOM; signing may be async.
 *
 * Each call into a room goes down the relay (`/api/m/<sandbox>/api/room/…`, this account's session in its own
 * header) carrying
 *
 *   authorization: Bearer <guest pass>     minted at `POST /v2/guest-pass`,
 *                                          kept here, renewed at 8 minutes
 *   x-cookrew-guest-proof: <ms>.<jwk>.<sig> this device's key signing
 *                                          `cookrew-guest/1 <METHOD> <path> <ms>`
 *
 * On the desktop the pass and the key never leave main: the renderer asks by
 * room and is answered messages. On the console the page is the device: the
 * pass lives in this client's memory only, and the key signs without its
 * bytes ever being readable. A room that answers 401 gets one new pass and
 * one more try; a second 401 is the answer (the owner took this person off
 * the list).
 */

export interface GuestClientDeps {
  /** This device's public key, as the registry knows it; null when signed out. */
  readonly publicJwk: () => Record<string, unknown> | null | Promise<Record<string, unknown> | null>
  /** This device's signature over a line, base64url; null when signed out. */
  readonly sign: (message: string) => string | null | Promise<string | null>
  readonly mintPass: (owner: string, deviceId: string) => Promise<AccountResult<{ pass: string; exp: number }>>
  readonly relayed: (deviceId: string, route: string, init: RequestInit) => Promise<{ ok: true; response: Response } | { ok: false; reason: string }>
  readonly now?: () => number
  /** CALL_MS, shortened by a test. */
  readonly callMs?: number
}

export interface RoomKey {
  readonly owner: string
  readonly deviceId: string
}

/** status 0: nothing answered (no pass, the relay down). */
export interface GuestAnswer {
  readonly status: number
  readonly body: unknown
}

export interface GuestClient {
  call(room: RoomKey, method: 'GET' | 'POST', route: string, body?: unknown): Promise<GuestAnswer>
  /** New messages as said; `onEnd` once the stream is over, with its status (0 when nothing answered). */
  stream(room: RoomKey, after: number, onMessage: (message: RoomMessage) => void, onEnd: (status: number) => void): () => void
  /**
   * One of the member's routes as it answers, its body unread (a stream stays a
   * stream): how the member's app reads the room's canvas (MEMBER_VIEW_ROUTES).
   * Null when nothing answered or the route is not a member's.
   */
  fetch(room: RoomKey, method: 'GET' | 'POST', route: string, init?: GuestFetchInit): Promise<Response | null>
  /** Forget the passes held (sign-out, a lock). */
  forget(): void
}

export interface GuestFetchInit {
  /** A request body already said as JSON text. */
  readonly body?: string
  readonly accept?: string
  readonly signal?: AbortSignal
}

/** A pass is used for this long, then a new one is asked for (it lives ten minutes). */
export const PASS_REFRESH_MS = 8 * 60_000
/** Never used this close to its end, whatever its age. */
const PASS_MARGIN_MS = 60_000
/** The most a JSON answer brings back: a diff of 1 MB, quoted. */
const ANSWER_MAX = 3 * 1024 * 1024
/**
 * How long a call may take, its answer read: ANSWER_MAX on a line of 22 KB/s, and the relay's half minute for
 * a first word. The relay ends an answer that goes silent, not one that comes a byte at a time.
 */
export const CALL_MS = 180_000

const keyOf = (room: RoomKey): string => `${room.owner}/${room.deviceId}`

/** base64url of a string's UTF-8 bytes, without node's Buffer (the console's page has none). */
export function base64urlOfText(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const publicPart = (jwk: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(['kty', 'crv', 'x', 'y'].flatMap((name) => (typeof jwk[name] === 'string' ? [[name, jwk[name]]] : [])))

export function createGuestClient(deps: GuestClientDeps): GuestClient {
  const now = deps.now ?? Date.now
  let passes = new Map<string, { pass: string; exp: number; at: number }>()
  let minting = new Map<string, Promise<string | null>>()
  let lastAt = 0

  const pass = async (room: RoomKey, fresh: boolean): Promise<string | null> => {
    const key = keyOf(room)
    const held = passes.get(key)
    const at = now()
    if (!fresh && held && at - held.at < PASS_REFRESH_MS && held.exp - at > PASS_MARGIN_MS) return held.pass
    const already = minting.get(key)
    if (already) return already
    const asked = deps
      .mintPass(room.owner, room.deviceId)
      .then((minted) => {
        if (!minted.ok) {
          passes = new Map([...passes].filter(([one]) => one !== key))
          return null
        }
        passes = new Map([...passes, [key, { pass: minted.value.pass, exp: minted.value.exp, at: now() }]])
        return minted.value.pass
      })
      .catch(() => null)
      .finally(() => {
        minting = new Map([...minting].filter(([one]) => one !== key))
      })
    minting = new Map([...minting, [key, asked]])
    return asked
  }

  /** The proof header for one request, or null when this device cannot sign. */
  const proof = async (method: string, route: string): Promise<string | null> => {
    const jwk = await deps.publicJwk()
    if (jwk === null) return null
    // Every proof a new moment (read and moved in one step): the room spends each (key, line) once.
    const at = Math.max(now(), lastAt + 1)
    lastAt = at
    const sig = await deps.sign(guestProofMessage(method, `/${route}`, at))
    if (sig === null) return null
    return `${at}.${base64urlOfText(JSON.stringify(publicPart(jwk)))}.${sig}`
  }

  const send = async (room: RoomKey, method: 'GET' | 'POST', route: string, body: string | undefined, fresh: boolean, init?: GuestFetchInit): Promise<Response | null> => {
    const held = await pass(room, fresh)
    const signed = await proof(method, route)
    if (held === null || signed === null) return null
    const accept = init?.accept ?? (route.startsWith('api/room/stream') ? 'text/event-stream' : 'application/json')
    const sent = await deps.relayed(room.deviceId, route, {
      method,
      headers: { authorization: `Bearer ${held}`, [GUEST_PROOF_HEADER]: signed, accept },
      ...(body !== undefined ? { body } : {}),
      ...(init?.signal ? { signal: init.signal } : {})
    })
    return sent.ok ? sent.response : null
  }

  /** Sent, and once more with a new pass when the room said 401. */
  const exchangeText = async (room: RoomKey, method: 'GET' | 'POST', route: string, text: string | undefined, init?: GuestFetchInit): Promise<Response | null> => {
    // Only what a member may reach (shared/room-guest-routes.ts): the relay would refuse the rest anyway.
    if (!isGuestRoute(method, route)) return null
    const first = await send(room, method, route, text, false, init)
    if (first === null || first.status !== 401) return first
    await first.body?.cancel().catch(() => undefined)
    return send(room, method, route, text, true, init)
  }
  const exchange = (room: RoomKey, method: 'GET' | 'POST', route: string, body?: unknown, init?: GuestFetchInit): Promise<Response | null> =>
    exchangeText(room, method, route, body === undefined ? undefined : JSON.stringify(body), init)

  return {
    call: async (room, method, route, body) => {
      const late = AbortSignal.timeout(deps.callMs ?? CALL_MS)
      const response = await exchange(room, method, route, body, { signal: late }).catch(() => null)
      if (response === null) return { status: 0, body: null }
      const said = await boundedJson(response, ANSWER_MAX)
      return { status: said === null && late.aborted ? 0 : response.status, body: said }
    },
    stream: (room, after, onMessage, onEnd) => {
      let stopped = false
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
      void (async () => {
        const response = await exchange(room, 'GET', `api/room/stream?after=${Math.max(0, Math.floor(after))}`).catch(() => null)
        if (response === null || !response.ok || !response.body) {
          await response?.body?.cancel().catch(() => undefined)
          if (!stopped) onEnd(response?.status ?? 0)
          return
        }
        reader = response.body.getReader()
        await readEvents(reader, (event, data) => {
          if (event !== 'message' || stopped) return
          const message = parseRoomMessage(data)
          if (message) onMessage(message)
        }).catch(() => undefined)
        if (!stopped) onEnd(response.status)
      })()
      return () => {
        stopped = true
        void reader?.cancel().catch(() => undefined)
      }
    },
    fetch: (room, method, route, init) => exchangeText(room, method, route, init?.body, init).catch(() => null),
    forget: () => {
      passes = new Map()
    }
  }
}

/** SSE frames off a body: `event:` and `data:` lines, a blank line ends one. */
export async function readEvents(reader: ReadableStreamDefaultReader<Uint8Array>, onEvent: (event: string, data: unknown) => void): Promise<void> {
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    buffer += decoder.decode(value, { stream: true })
    let end = buffer.indexOf('\n\n')
    while (end !== -1) {
      const frame = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const lines = frame.split('\n')
      const event = lines.find((line) => line.startsWith('event: '))?.slice(7) ?? 'message'
      const data = lines.filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n')
      if (data !== '') {
        try {
          onEvent(event, JSON.parse(data))
        } catch {
          // A frame that is not JSON is not a message.
        }
      }
      end = buffer.indexOf('\n\n')
    }
    // A frame larger than any message is not one: the stream is given up rather than held in memory.
    if (buffer.length > 64 * 1024) throw new Error('room stream frame too large')
  }
}
