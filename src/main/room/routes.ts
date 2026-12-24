import type http from 'node:http'
import { bearerToken, readJson, respondJson, startSse } from '../mobile-http'
import { GUEST_HINT_HEADER, GUEST_PROOF_HEADER, isRoomPath, mentionsAgent, ROOM_PAGE_MAX, type RoomAuthor, type RoomMessage } from '../../shared/room'
import { isGuestPath, isMemberViewRoute } from '../../shared/room-guest-routes'
import { handleCardRoute, isCardPath } from './card-routes'
import { handleArtifactRoute, type RoomArtifacts } from './room-artifacts'
import type { GuestGate } from './guest-gate'
import type { RoomCards } from './room-cards'
import type { LooseDoor } from '../loose-words'
import type { StopAnswer } from '../stop-turn'
import { isLooseRead, looseOp, looseRead, looseWrite, type RoomLoose } from './room-loose'
import { isMakeOp, makeWrite, type RoomMaker } from './room-make'
import { MEMBERS_DEADLINE_MS, type MemberStanding, type RoomMembers } from './room-members'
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
 *   …    /api/room/cards…               the room's cards: agent, browsers (seen; operated by
 *                                       creator or grantee), notes (read and written)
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
  /**
   * The workspace the room works in (its agent's card's), which a member's reads
   * of the room's canvas are scoped to; null while the agent has no card yet.
   * Absent: a member reads the room's chat and cards only.
   */
  readonly workspaceId?: () => string | null
  /** The sandbox's Active-board pile (main/loose-words.ts), shared by the room (room-loose.ts); absent: none. */
  readonly loose?: () => LooseDoor | null
  /** A member's agent made in the room's workspace (room-make.ts); absent: none. */
  readonly make?: () => RoomMaker | null
  /** Artifacts the room's agents handed to people (room-artifacts.ts); absent: none. */
  readonly artifacts?: () => RoomArtifacts | null
  /** A running turn of the room's workspace stopped (room-loose.ts · stop): the Esc a person's Stop is. */
  readonly stop?: (terminalId: string) => Promise<StopAnswer>
}

/**
 * A member's read of the room's canvas, admitted (MEMBER_VIEW_ROUTES): the
 * server answers it as a read-only caller scoped to this workspace and nothing
 * else (mobile-server.ts · memberView).
 */
export interface MemberView {
  readonly memberView: string
  readonly username: string
  /** Hold the answer to the member's standing: ended on removal, a stale list, the pass's end or the room's (holdMemberView). */
  readonly hold: (response: http.ServerResponse) => void
}

/** What handleGuestRequest did: nothing (false), answered (true), or a member's read for the server to answer. */
export type GuestHandled = boolean | MemberView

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
  /** The room's Active-board words (room-loose.ts); absent or null: their reads and writes are 404. */
  readonly loose?: RoomLoose | null
  /** The room's agent maker (room-make.ts); absent or null: a make is 404. */
  readonly make?: RoomMaker | null
  /** The room's handed artifacts (room-artifacts.ts); absent or null: their routes are 404. */
  readonly artifacts?: RoomArtifacts | null
}

/** A body holding one message: far under this. */
const BODY_MAX = 32 * 1024
/** How often an open stream checks whether the room ended. */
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
): Promise<GuestHandled> {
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
  if (isMemberViewRoute(request.method ?? 'GET', `${url.pathname.slice(1)}${url.search}`)) return memberViewOf(response, door, await caller(), deps.now)
  await handleRoomRoutes(request, response, url, { room: door?.service ?? null, cards: door?.cards ?? null, caller, loose: roomLooseOf(door), make: door?.make?.() ?? null, artifacts: door?.artifacts?.() ?? null, ...(deps.now ? { now: deps.now } : {}) })
  return true
}

/**
 * A MEMBER'S READ OF THE ROOM'S CANVAS (MEMBER_VIEW_ROUTES), once the door let
 * them in: the workspace it is scoped to, for the server to answer read-only.
 * A room with no workspace to show (no agent card yet, or a door that keeps
 * none) is 404, never the computer's focused workspace. Reads stay open on an
 * ended room, as the room's own lines do.
 */
export async function memberViewOf(response: http.ServerResponse, door: RoomDoor | null, caller: RoomCallerAnswer, now: () => number = Date.now): Promise<GuestHandled> {
  if (refusedCaller(response, caller)) return true
  if (door === null || caller === null || caller === 'unchecked') return true
  const workspace = door.workspaceId?.() ?? null
  if (workspace === null) {
    respondJson(response, 404, { error: 'no_room_workspace' })
    return true
  }
  // The room's chat stays readable once it ended; its live canvas does not.
  if ((await door.service.state().catch(() => 'open' as const)) === 'ended') {
    respondJson(response, 409, { error: 'room_ended' })
    return true
  }
  door.service.seen(caller.username)
  const room = door.service
  const guest = caller
  return { memberView: workspace, username: caller.username, hold: (held) => holdMemberView(held, room, guest, now) }
}

/**
 * A MEMBER'S ANSWER LASTS AS LONG AS THEIR STANDING (security review of the
 * member's canvas read): a stream of the room's canvas (its events, its fleet
 * feed, a card's live pane) is cut when the owner takes the member off the
 * list, when the list can no longer vouch for them, when their pass ends, and
 * when the room ends, as the room's own stream is. A plain answer is over
 * before any of these, and its stops go with its close.
 */
export function holdMemberView(response: http.ServerResponse, room: RoomService, caller: RoomCaller, now: () => number = Date.now): void {
  if (caller.role !== 'guest') return
  let open = true
  const stops: Array<() => void> = []
  const end = (): void => {
    if (!open) return
    open = false
    for (const stop of stops) stop()
    if (!response.writableEnded) response.destroy()
  }
  stops.push(room.members.onRemoved((gone) => {
    if (gone.includes(caller.username)) end()
  }))
  stops.push(watchGuestFreshness(room.members, caller.username, now, end))
  const expiry = setTimeout(end, Math.min(Math.max(0, caller.exp - now()), 15 * 60_000))
  expiry.unref?.()
  stops.push(() => clearTimeout(expiry))
  const endedCheck = setInterval(() => {
    void room.state().then((state) => {
      if (state === 'ended') end()
    }).catch(() => undefined)
  }, STREAM_CHECK_MS)
  endedCheck.unref?.()
  stops.push(() => clearInterval(endedCheck))
  response.once('close', () => {
    open = false
    for (const stop of stops) stop()
  })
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
export async function stateRefusal(room: RoomService, role: RoomCaller['role'], options?: { readonly refresh?: boolean; readonly after?: number }): Promise<{ readonly status: number; readonly body: unknown } | null> {
  if (role === 'owner') return (await room.state().catch(() => 'open' as const)) === 'ended' ? { status: 409, body: { error: 'room_ended' } } : null
  const read = await room.stateKnown(options).catch(() => ({ unknown: 'unreachable' as const }))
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

type Route = 'info' | 'messages' | 'stream' | 'diff' | 'collab'
const ROUTES: Record<string, Route> = {
  '/api/room': 'info',
  '/api/room/messages': 'messages',
  '/api/room/stream': 'stream',
  '/api/room/diff': 'diff',
  // The owner's switch for room collaboration (room-collab.ts): the owner's pairing only. Not in the guest table.
  '/api/room/collab': 'collab'
}

/** True when the request was a room route and has been answered. */
export async function handleRoomRoutes(request: http.IncomingMessage, response: http.ServerResponse, url: URL, deps: RoomRouteDeps): Promise<boolean> {
  if (!isRoomPath(url.pathname)) return false
  const room = deps.room
  if (room === null) {
    respondJson(response, 404, NO_ROOM)
    return true
  }
  if (isCardPath(url.pathname)) return handleCardRoute(request, response, url, { room, cards: deps.cards ?? null, caller: deps.caller })
  if (await handleArtifactRoute(request, response, url, { room, artifacts: deps.artifacts ?? null, caller: deps.caller })) return true
  const route = ROUTES[url.pathname]
  if (route === undefined) {
    respondJson(response, 404, { error: 'Not found' })
    return true
  }
  const method = request.method ?? 'GET'
  if (method !== 'GET' && !(method === 'POST' && (route === 'messages' || route === 'collab'))) {
    respondJson(response, 405, { error: 'method not allowed' })
    return true
  }
  // A word said is a change: a member's standing is read again unless the list was read in the last 2 s.
  const caller = await deps.caller(method === 'POST' ? { fresh: true } : undefined)
  if (refusedCaller(response, caller)) return true
  if (caller === null || caller === 'unchecked') return true
  const now = deps.now ?? Date.now
  if (route === 'collab') return collabRoute(request, response, room, caller, method)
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
    return post(request, response, room, caller, now, deps.loose, deps.make)
  }
  if (route === 'info') respondJson(response, 200, await room.info())
  else if (route === 'messages' && isLooseRead(url)) looseRead(response, deps.loose)
  else if (route === 'messages') respondJson(response, 200, { messages: room.messages(afterOf(url), limitOf(url)) })
  else if (route === 'diff') respondJson(response, 200, await room.diff())
  else stream(request, response, url, room, caller, now)
  return true
}

/** The room's pile and the workspace it is for, when the door keeps both. */
function roomLooseOf(door: RoomDoor | null): RoomLoose | null {
  const pile = door?.loose?.() ?? null
  return pile && door?.workspaceId ? { door: pile, workspaceId: door.workspaceId, ...(door.stop ? { stop: door.stop } : {}) } : null
}

async function post(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  room: RoomService,
  caller: RoomCaller,
  now: () => number,
  loose?: RoomLoose | null,
  make?: RoomMaker | null
): Promise<boolean> {
  const author: RoomAuthor = { username: caller.username, role: caller.role }
  let body: unknown
  try {
    body = await readJson<unknown>(request, BODY_MAX)
  } catch {
    respondJson(response, 400, { error: 'The message could not be read.' })
    return true
  }
  // Words for the Active board, not the chat (room-loose.ts): said as the caller, never as the body says.
  if (looseOp(body) !== null) {
    await looseWrite(response, room, caller, body as Record<string, unknown>, loose)
    return true
  }
  // An agent made for the caller (room-make.ts): made by the caller, never as the body says.
  if (isMakeOp(body)) {
    await makeWrite(response, room, caller, body as Record<string, unknown>, make, now)
    return true
  }
  // The text and nothing else: an `author` in the body is not read at all.
  const text = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as { text?: unknown }).text : undefined
  // A member's `@agent` is kept only while the owner's collaboration is on now (room-collab.ts); otherwise only the
  // owner asks the agent, and the line is refused rather than kept as if it might run. It is checked again at its turn.
  if (author.role === 'guest' && typeof text === 'string' && mentionsAgent(text) && (await room.collab())?.on !== true) {
    respondJson(response, 403, { error: 'agent_owner_only' })
    return true
  }
  // The rate first: a member over it costs the owner's registry nothing.
  if (!room.admitPost(author)) {
    respondJson(response, 429, { error: 'Too many messages. Wait a minute.' })
    return true
  }
  // Both facts from reads started after the body arrived (marked here), each shared with any check whose read also did.
  const stateAfter = room.stateMark()
  const membersAfter = room.members.readMark()
  const [state, membership] = await Promise.all([
    stateRefusal(room, caller.role, { refresh: true, after: stateAfter }),
    caller.role === 'guest' && caller.exp > now() ? room.members.confirmWrite(caller.username, membersAfter) : Promise.resolve<MemberStanding>('out')
  ])
  if (response.destroyed || response.writableEnded) return true
  const standing = caller.role === 'guest' ? appendStanding(room, caller, membership, now()) : caller
  if (refusedCaller(response, standing)) return true
  if (state !== null) {
    respondJson(response, state.status, state.body)
    return true
  }
  const answer = room.post(author, text, { admitted: true })
  respondJson(response, answer.ok ? 201 : answer.status, answer.ok ? { message: answer.message } : { error: answer.error })
  return true
}

/**
 * THE OWNER'S SWITCH (room-collab.ts): GET is how it stands; POST `{ on, ack }`
 * turns it on (the warning's version acknowledged, on a sandbox the registry
 * says is hosted) or off. The owner's pairing only: a guest never reaches this
 * route (it is not in the guest table), and is refused here as well.
 */
async function collabRoute(request: http.IncomingMessage, response: http.ServerResponse, room: RoomService, caller: RoomCaller, method: string): Promise<boolean> {
  if (caller.role !== 'owner') {
    respondJson(response, 403, { error: 'owner_only' })
    return true
  }
  if (method === 'GET') {
    const now = await room.collab()
    if (now === null) respondJson(response, 404, { error: 'no_collaboration' })
    else respondJson(response, 200, now)
    return true
  }
  let body: unknown
  try {
    body = await readJson<unknown>(request, BODY_MAX)
  } catch {
    respondJson(response, 400, { error: 'The request could not be read.' })
    return true
  }
  const asked = typeof body === 'object' && body !== null ? (body as { on?: unknown; ack?: unknown }) : {}
  if (typeof asked.on !== 'boolean') {
    respondJson(response, 400, { error: 'on_required' })
    return true
  }
  const answer = await room.setCollab(asked.on, caller.username, asked.ack)
  respondJson(response, answer.ok ? 200 : answer.status, answer.ok ? answer.state : { error: answer.error })
  return true
}

/** Recheck local membership and expiry after both registry reads, with no yield before append. */
function appendStanding(room: RoomService, caller: Extract<RoomCaller, { role: 'guest' }>, membership: MemberStanding, now: number): RoomCallerAnswer {
  if (caller.exp <= now) return null
  const standing = membership === 'in' ? room.members.writeStanding(caller.username) : membership
  return standing === 'in' ? caller : standing === 'out' ? null : 'unchecked'
}

/** How long before a stream's deadline its list is read again: room for two reads that time out, and a margin. */
const STREAM_REFRESH_LEAD_MS = 2 * MEMBERS_DEADLINE_MS + 2_000
/** A failed refresh is tried again this soon, until there is no time left for one before the deadline. */
const STREAM_RETRY_MS = 1_000

/**
 * Start refreshing ahead of the deadline, retrying a failed read until it
 * would no longer finish in time; never extend a stream because a read is in flight.
 */
function watchGuestFreshness(members: RoomMembers, username: string, now: () => number, end: () => void): () => void {
  let stopped = false
  let expiry: ReturnType<typeof setTimeout> | undefined
  let refresh: ReturnType<typeof setTimeout> | undefined
  const arm = (): void => {
    if (stopped) return
    const deadline = members.freshUntil(username)
    if (deadline === null || deadline <= now()) return end()
    clearTimeout(expiry)
    clearTimeout(refresh)
    expiry = setTimeout(arm, deadline - now())
    expiry.unref?.()
    const attempt = (): void => {
      if (stopped) return
      void members.refresh().then(() => {
        if (stopped) return
        const current = members.freshUntil(username)
        if (current !== null && current > deadline) return arm()
        // Still on the old list: try again while a read could still finish before the deadline.
        if (deadline - now() > MEMBERS_DEADLINE_MS + STREAM_RETRY_MS) {
          refresh = setTimeout(attempt, STREAM_RETRY_MS)
          refresh.unref?.()
        }
      })
    }
    refresh = setTimeout(attempt, Math.max(0, deadline - now() - STREAM_REFRESH_LEAD_MS))
    refresh.unref?.()
  }
  arm()
  return () => {
    stopped = true
    clearTimeout(expiry)
    clearTimeout(refresh)
  }
}

/** New messages as they are said; membership freshness and pass expiry bound guest streams. */
function stream(request: http.IncomingMessage, response: http.ServerResponse, url: URL, room: RoomService, caller: RoomCaller, now: () => number): void {
  const fresh = (): boolean => caller.role === 'owner' || Math.min(room.members.freshUntil(caller.username) ?? 0, caller.exp) > now()
  if (!fresh()) {
    refusedCaller(response, 'unchecked')
    return
  }
  const send = startSse(response)
  const stops: (() => void)[] = []
  let open = true
  const end = (): void => {
    if (!open) return
    open = false
    for (const stop of stops) stop()
    if (!response.writableEnded && !response.destroyed) response.end()
  }
  const push = (message: RoomMessage): void => {
    // Check at emission as well as on the timer: a busy event loop may run
    // a message callback before a timer that is already due.
    if (!fresh()) return end()
    if (open) send('message', message)
  }
  // What was said since `after`, every page of it, then what is said from now on.
  let page = room.messages(afterOf(url))
  while (open && page.length > 0) {
    for (const message of page) push(message)
    page = page.length < ROOM_PAGE_MAX ? [] : room.messages(page[page.length - 1].id)
  }
  if (!open) return
  stops.push(room.subscribe(push))
  // An ended room keeps its last page and says so; the stream closes.
  const endedIfOver = (): void => {
    void room.state().then((state) => {
      if (state === 'ended' && open) {
        send('ended', { error: 'room_ended' })
        end()
      }
    }).catch(() => undefined)
  }
  endedIfOver()
  const stateCheck = setInterval(endedIfOver, STREAM_CHECK_MS)
  stateCheck.unref?.()
  stops.push(() => clearInterval(stateCheck))
  if (caller.role === 'guest') {
    stops.push(room.members.onRemoved((gone) => {
      if (gone.includes(caller.username)) end()
    }))
    stops.push(watchGuestFreshness(room.members, caller.username, now, end))
    // A pass lives ten minutes; the bound keeps a timer sane whatever a claim says.
    const expiry = setTimeout(end, Math.min(Math.max(0, caller.exp - now()), 15 * 60_000))
    expiry.unref?.()
    stops.push(() => clearTimeout(expiry))
  }
  request.once('close', end)
  response.once('close', end)
}
