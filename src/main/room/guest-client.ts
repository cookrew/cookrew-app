import type { AccountResult } from '../../shared/account-v2'
import { GUEST_PROOF_HEADER, guestProofMessage, isRoomRoute, parseGuestRooms, parseRoomMessage, type GuestRoom, type RoomMessage } from '../../shared/room'

/**
 * A GUEST IN ANOTHER ACCOUNT'S ROOM (S6), from this desktop's main process.
 *
 * The rooms come from `GET /v2/me/guest-of`; each call into one goes down the
 * relay (`/api/m/<sandbox>/api/room/…`, this account's session in its own
 * header) carrying
 *
 *   authorization: Bearer <guest pass>     minted at `POST /v2/guest-pass`,
 *                                          kept here, renewed at 8 minutes
 *   x-cookrew-guest-proof: <ms>.<jwk>.<sig> this device's key signing
 *                                          `cookrew-guest/1 <METHOD> <path> <ms>`
 *
 * The pass and the key never leave main: the renderer asks by room and is
 * answered messages. A room that answers 401 gets one new pass and one more
 * try; a second 401 is the answer (the owner took this person off the list).
 */

export interface GuestClientDeps {
  /** This device's public key, as the registry knows it; null when signed out. */
  readonly publicJwk: () => Record<string, unknown> | null
  /** This device's signature over a line; null when signed out. */
  readonly sign: (message: string) => string | null
  readonly guestOf: () => Promise<AccountResult<unknown>>
  readonly mintPass: (owner: string, deviceId: string) => Promise<AccountResult<{ pass: string; exp: number }>>
  readonly relayed: (deviceId: string, route: string, init: RequestInit) => Promise<{ ok: true; response: Response } | { ok: false; reason: string }>
  readonly now?: () => number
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
  list(): Promise<{ ok: true; rooms: GuestRoom[] } | { ok: false; why: string }>
  call(room: RoomKey, method: 'GET' | 'POST', route: string, body?: unknown): Promise<GuestAnswer>
  /** New messages as said; `onEnd` once the stream is over, with its status (0 when nothing answered). */
  stream(room: RoomKey, after: number, onMessage: (message: RoomMessage) => void, onEnd: (status: number) => void): () => void
  /** Forget the passes held (sign-out, a lock). */
  forget(): void
}

/** A pass is used for this long, then a new one is asked for (it lives ten minutes). */
export const PASS_REFRESH_MS = 8 * 60_000
/** Never used this close to its end, whatever its age. */
const PASS_MARGIN_MS = 60_000
/** The most a JSON answer brings back: a diff of 1 MB, quoted. */
const ANSWER_MAX = 3 * 1024 * 1024

const keyOf = (room: RoomKey): string => `${room.owner}/${room.deviceId}`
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
  const proof = (method: string, route: string): string | null => {
    const jwk = deps.publicJwk()
    if (jwk === null) return null
    // Every proof a new moment: the room spends each (key, line) once.
    const at = Math.max(now(), lastAt + 1)
    lastAt = at
    const sig = deps.sign(guestProofMessage(method, `/${route}`, at))
    if (sig === null) return null
    return `${at}.${Buffer.from(JSON.stringify(publicPart(jwk)), 'utf8').toString('base64url')}.${sig}`
  }

  const send = async (room: RoomKey, method: 'GET' | 'POST', route: string, body: string | undefined, fresh: boolean): Promise<Response | null> => {
    const held = await pass(room, fresh)
    const signed = proof(method, route)
    if (held === null || signed === null) return null
    const sent = await deps.relayed(room.deviceId, route, {
      method,
      headers: { authorization: `Bearer ${held}`, [GUEST_PROOF_HEADER]: signed, accept: route.startsWith('api/room/stream') ? 'text/event-stream' : 'application/json' },
      ...(body !== undefined ? { body } : {})
    })
    return sent.ok ? sent.response : null
  }

  /** Sent, and once more with a new pass when the room said 401. */
  const exchange = async (room: RoomKey, method: 'GET' | 'POST', route: string, body?: unknown): Promise<Response | null> => {
    if (!isRoomRoute(route)) return null
    const text = body === undefined ? undefined : JSON.stringify(body)
    const first = await send(room, method, route, text, false)
    if (first === null || first.status !== 401) return first
    await first.body?.cancel().catch(() => undefined)
    return send(room, method, route, text, true)
  }

  return {
    list: async () => {
      const answer = await deps.guestOf()
      return answer.ok ? { ok: true, rooms: parseGuestRooms(answer.value) } : { ok: false, why: answer.message ?? answer.reason }
    },
    call: async (room, method, route, body) => {
      const response = await exchange(room, method, route, body).catch(() => null)
      if (response === null) return { status: 0, body: null }
      const said = Number(response.headers.get('content-length'))
      if (Number.isFinite(said) && said > ANSWER_MAX) {
        await response.body?.cancel().catch(() => undefined)
        return { status: response.status, body: null }
      }
      const text = await response.text().catch(() => '')
      try {
        return { status: response.status, body: text === '' || text.length > ANSWER_MAX ? null : (JSON.parse(text) as unknown) }
      } catch {
        return { status: response.status, body: null }
      }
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
