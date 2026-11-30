import type http from 'node:http'
import { bearerToken, readJson, respondJson, startSse } from '../mobile-http'
import { GUEST_HINT_HEADER, GUEST_PROOF_HEADER, isRoomPath, mentionsAgent, ROOM_PAGE_MAX, type RoomAuthor } from '../../shared/room'
import { isGuestPath } from '../../shared/room-guest-routes'
import { handleCardRoute, isCardPath } from './card-routes'
import type { GuestGate } from './guest-gate'
import type { RoomCards } from './room-cards'
import type { RoomService } from './room-service'

/**
 * THE ROOM'S ROUTES ON A SANDBOX DEVICE (S6), for two callers and nobody else:
 *
 *   the owner  the owner's pairing, as api/sandboxes asks it (mobile-server);
 *   a guest    a guest pass and a proof of the guest's device key
 *              (guest-gate.ts), still on the owner's list (room-members.ts).
 *
 *   GET  /api/room                      name, owner, agent, members
 *   GET  /api/room/messages?after=<id>  at most 200, oldest first
 *   GET  /api/room/stream?after=<id>    SSE `message` events
 *   POST /api/room/messages {text}      said by whoever the door let in
 *   GET  /api/room/diff                 { text, truncated }: the workspace's git diff
 *   …    /api/room/cards…               the member's cards: agent, browser, note
 *                                       (card-routes.ts, room-cards.ts)
 *
 * A REQUEST THAT CARRIES A GUEST PASS IS ANSWERED HERE AND ONLY HERE
 * (`handleGuestRequest`, mounted in mobile-server ahead of every other route):
 * a route of the member's table (shared/room-guest-routes.ts) is served to an
 * admitted guest, anything else is 403 before any other route is consulted. No
 * other route reads a guest pass, so no other route can be opened with one.
 *
 * Not a sandbox device: every room route is 404.
 */

export type RoomCaller =
  | { readonly role: 'owner'; readonly username: string }
  | { readonly role: 'guest'; readonly username: string; readonly exp: number }

export interface RoomDoor {
  readonly service: RoomService
  readonly gate: GuestGate
  /** The cards a member may use (room-cards.ts); absent where the room has none to offer. */
  readonly cards?: RoomCards | null
}

/** Who asked: the owner, a member, null for nobody (401), or 'unchecked' (503): cookrew.dev could not be asked. */
export type RoomCallerAnswer = RoomCaller | 'unchecked' | null

export interface RoomRouteDeps {
  /** Null on a computer that is no sandbox device. */
  readonly room: RoomService | null
  /** The room's cards; absent or null: every card route is 404. */
  readonly cards?: RoomCards | null
  /** Who asked; `fresh` asks the member list again unless it was read in the last 2 s (a change is about to be made). */
  readonly caller: (options?: { readonly fresh?: boolean }) => Promise<RoomCallerAnswer>
  readonly now?: () => number
}

/** A body holding one message: far under this. */
const BODY_MAX = 32 * 1024
/** How often an open guest stream has the list read again. */
const STREAM_CHECK_MS = 30_000

export const NO_ROOM = { error: 'There is no room on this computer.' } as const

/** A bearer whose body says `scope: 'guest'` (signature not checked: this only decides where it is answered). */
export function guestScoped(token: string | null): boolean {
  if (token === null) return false
  const [body] = token.split('.')
  if (!body) return false
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && (parsed as { scope?: unknown }).scope === 'guest'
  } catch {
    return false
  }
}

const single = (value: string | string[] | undefined): string | null => (typeof value === 'string' ? value : null)

/** Is this a guest's request: the proof header, or a guest pass for a bearer? */
export const isGuestRequest = (request: http.IncomingMessage): boolean =>
  request.headers[GUEST_PROOF_HEADER] !== undefined || guestScoped(bearerToken(request))

/**
 * A GUEST'S REQUEST, WHEREVER IT WAS SENT. True when the request was a guest's
 * and has been answered; false for anything else, which goes on to the routes
 * that are not this file's. `door` is null on a computer with no room.
 */
export async function handleGuestRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: { readonly door: RoomDoor | null; readonly bridgedDeviceId: string | null; readonly now?: () => number }
): Promise<boolean> {
  if (!isGuestRequest(request)) return false
  // The member's table, by method and path: a terminal, LIVE, a file or a setting is never one of them.
  if (!isGuestPath(request.method ?? 'GET', `${url.pathname}${url.search}`)) {
    respondJson(response, 403, { error: 'A guest pass opens this computer’s room and nothing else.' })
    return true
  }
  const door = deps.door
  const caller = async (options?: { readonly fresh?: boolean }): Promise<RoomCallerAnswer> => {
    if (door === null) return null
    const identity = await door.gate.admit({
      method: request.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      pass: bearerToken(request),
      proof: single(request.headers[GUEST_PROOF_HEADER]),
      bridgedDeviceId: deps.bridgedDeviceId,
      hint: single(request.headers[GUEST_HINT_HEADER])
    })
    if (identity === 'unchecked' || identity === null) return identity
    // Not on the list is a refusal (401); a list that could not be read is said as such (503), never as "removed".
    const standing = await door.service.members.admission(identity.username, identity.jti, options)
    if (standing === 'unknown') return 'unchecked'
    return standing === 'in' ? { role: 'guest', username: identity.username, exp: identity.exp } : null
  }
  await handleRoomRoutes(request, response, url, { room: door?.service ?? null, cards: door?.cards ?? null, caller, ...(deps.now ? { now: deps.now } : {}) })
  return true
}

/** 401 for nobody, 503 for a standing that could not be checked; true when answered. */
export function refusedCaller(response: http.ServerResponse, caller: RoomCallerAnswer): boolean {
  if (caller === null) {
    respondJson(response, 401, { error: 'This room is for its members.' })
    return true
  }
  if (caller === 'unchecked') {
    respondJson(response, 503, { error: 'members_unknown' })
    return true
  }
  return false
}

/**
 * MAY THIS CALLER CHANGE THE ROOM NOW? Ended: 409 for anyone. For a member,
 * only a state the registry said lately counts: `missing` and `unreachable`
 * are 503 `room_state_unknown`, each said as itself. The owner reads them as
 * open, as before: the owner's own pairing is the authority on its sandbox.
 */
export async function stateRefusal(room: RoomService, role: RoomCaller['role']): Promise<{ readonly status: number; readonly body: unknown } | null> {
  if (role === 'owner') return (await room.state().catch(() => 'open' as const)) === 'ended' ? { status: 409, body: { error: 'room_ended' } } : null
  const read = await room.stateKnown().catch(() => ({ unknown: 'unreachable' as const }))
  if ('unknown' in read) return { status: 503, body: { error: 'room_state_unknown', why: read.unknown } }
  return read.state === 'ended' ? { status: 409, body: { error: 'room_ended' } } : null
}

const afterOf = (url: URL): number => {
  const raw = url.searchParams.get('after')
  const after = raw === null ? 0 : Number(raw)
  return Number.isSafeInteger(after) && after >= 0 ? after : 0
}

const limitOf = (url: URL): number => {
  const raw = Number(url.searchParams.get('limit') ?? ROOM_PAGE_MAX)
  return Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, ROOM_PAGE_MAX) : ROOM_PAGE_MAX
}

type Route = 'info' | 'messages' | 'stream' | 'diff'
const ROUTES: Record<string, Route> = { '/api/room': 'info', '/api/room/messages': 'messages', '/api/room/stream': 'stream', '/api/room/diff': 'diff' }

/** True when the request was a room route and has been answered. */
export async function handleRoomRoutes(request: http.IncomingMessage, response: http.ServerResponse, url: URL, deps: RoomRouteDeps): Promise<boolean> {
  if (!isRoomPath(url.pathname)) return false
  const room = deps.room
  if (room === null) {
    respondJson(response, 404, NO_ROOM)
    return true
  }
  if (isCardPath(url.pathname)) return handleCardRoute(request, response, url, { room, cards: deps.cards ?? null, caller: deps.caller })
  const route = ROUTES[url.pathname]
  if (route === undefined) {
    respondJson(response, 404, { error: 'Not found' })
    return true
  }
  const method = request.method ?? 'GET'
  if (method !== 'GET' && !(method === 'POST' && route === 'messages')) {
    respondJson(response, 405, { error: 'method not allowed' })
    return true
  }
  // A word said is a change: a member's standing is read again unless the list was read in the last 2 s.
  const caller = await deps.caller(method === 'POST' ? { fresh: true } : undefined)
  if (refusedCaller(response, caller)) return true
  if (caller === null || caller === 'unchecked') return true
  const author: RoomAuthor = { username: caller.username, role: caller.role }
  // Who asked is the door's answer, never the body's: that is what `present` reports.
  room.seen(caller.username)
  if (method === 'POST') {
    // Reads stay open on an ended room; a word said into it does not. A member speaks only into a room the registry
    // said lately is open; the owner, whose pairing is the authority here, as before (an unknown state reads open).
    const refused = await stateRefusal(room, caller.role)
    if (refused !== null) {
      respondJson(response, refused.status, refused.body)
      return true
    }
    return post(request, response, room, author)
  }
  if (route === 'info') respondJson(response, 200, await room.info())
  else if (route === 'messages') respondJson(response, 200, { messages: room.messages(afterOf(url), limitOf(url)) })
  else if (route === 'diff') respondJson(response, 200, await room.diff())
  else stream(request, response, url, room, caller, deps.now ?? Date.now)
  return true
}

async function post(request: http.IncomingMessage, response: http.ServerResponse, room: RoomService, author: RoomAuthor): Promise<boolean> {
  let body: unknown
  try {
    body = await readJson<unknown>(request, BODY_MAX)
  } catch {
    respondJson(response, 400, { error: 'The message could not be read.' })
    return true
  }
  // The text and nothing else: an `author` in the body is not read at all.
  const text = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as { text?: unknown }).text : undefined
  // Only the owner asks the agent (room-agent.ts): a member's `@agent` is refused, not kept as if it might run.
  if (author.role === 'guest' && typeof text === 'string' && mentionsAgent(text)) {
    respondJson(response, 403, { error: 'agent_owner_only' })
    return true
  }
  const answer = room.post(author, text)
  respondJson(response, answer.ok ? 201 : answer.status, answer.ok ? { message: answer.message } : { error: answer.error })
  return true
}

/**
 * New messages as they are said. A guest's stream ends the moment the owner's
 * list loses them (read again every 30 s while it is open), and when their
 * pass runs out: the client opens a new one with a new pass, and is asked again.
 */
function stream(request: http.IncomingMessage, response: http.ServerResponse, url: URL, room: RoomService, caller: RoomCaller, now: () => number): void {
  const send = startSse(response)
  // What was said since `after`, every page of it, then what is said from now on.
  let page = room.messages(afterOf(url))
  while (page.length > 0) {
    for (const message of page) send('message', message)
    page = page.length < ROOM_PAGE_MAX ? [] : room.messages(page[page.length - 1].id)
  }
  const stops: (() => void)[] = []
  let open = true
  const end = (): void => {
    if (!open) return
    open = false
    for (const stop of stops) stop()
    response.end()
  }
  stops.push(room.subscribe((message) => send('message', message)))
  // An ended room keeps its last page and says so; the stream closes.
  const endedIfOver = (): void => {
    void room
      .state()
      .then((state) => {
        if (state === 'ended' && open) {
          send('ended', { error: 'room_ended' })
          end()
        }
      })
      .catch(() => undefined)
  }
  endedIfOver()
  const stateCheck = setInterval(endedIfOver, STREAM_CHECK_MS)
  stateCheck.unref?.()
  stops.push(() => clearInterval(stateCheck))
  if (caller.role === 'guest') {
    stops.push(room.members.onRemoved((gone) => {
      if (gone.includes(caller.username)) end()
    }))
    const check = setInterval(() => void room.members.refresh(), STREAM_CHECK_MS)
    check.unref?.()
    stops.push(() => clearInterval(check))
    // A pass lives ten minutes; the bound keeps a timer sane whatever a claim says.
    const expiry = setTimeout(end, Math.min(Math.max(0, caller.exp - now()), 15 * 60_000))
    expiry.unref?.()
    stops.push(() => clearTimeout(expiry))
  }
  request.on('close', end)
}
