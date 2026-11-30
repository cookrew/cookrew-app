import { consoleMayAskRooms } from './console-scope'
import { readJsonBody } from './http'
import { factorError } from './v2-factor-copy'
import { v2Error } from './v2-copy'
import { noContent, refuse, signedIn, v2Json, type Signed, type V2Context } from './v2-http'
import { isRoomId, roomView, type RoomRefusal } from './v2-rooms'
import { refusedAsSandbox } from './v2-sandbox'

/**
 * ROOMS — THE ROUTES (src/shared/rooms.ts, "registry routes").
 *
 *   GET    /v2/me/rooms                every room this account hosts or is in
 *   PUT    /v2/rooms/:id/members       { usernames }   the owner names who is in it
 *   PUT    /v2/rooms/:id/owner         { username }    the owner hands it to a member
 *   DELETE /v2/rooms/:id/members/me    a member leaves
 *
 * Any signed-in device of a person, console sessions included (console-scope.ts
 * lists exactly these four). A sandbox reads the rooms and changes none: it is
 * entered, and its owner's people decide who enters it. A hosted sandbox asks
 * none of these (hosted-scope.ts): it reads its room on its own row.
 *
 * ONE ANSWER, not_found, for a room that does not exist and one the caller is
 * not in. The three changes share one limiter per account, ten an hour,
 * counted once the room and the caller's standing in it are known good.
 */

const SMALL_BODY = 16 * 1024

const STATUS: Record<RoomRefusal['reason'], number> = {
  not_found: 404,
  not_owner: 403,
  room_ended: 409,
  owner_must_transfer: 409,
  bad_members: 400,
  not_member: 400,
  unknown_user: 400,
  guest_full: 400
}

/** `not_owner` is a seat's word too (v2-copy.ts): a room's sentence is its own. */
const NOT_ROOM_OWNER = 'Only the room’s owner can change who is in it, or hand it on.'

/** A room's refusal, said as every room route says it (the invite routes too, v2-room-invites-routes.ts). */
export function refuseRoom(ctx: V2Context, out: RoomRefusal): void {
  if (out.reason === 'unknown_user' || out.reason === 'guest_full') {
    v2Json(ctx.response, 400, { ...v2Error(out.reason), usernames: out.usernames })
    return
  }
  if (out.reason === 'not_owner') {
    v2Json(ctx.response, 403, { error: 'not_owner', message: NOT_ROOM_OWNER })
    return
  }
  refuse(ctx.response, STATUS[out.reason], out.reason)
}

function listRooms(ctx: V2Context, signed: Signed): void {
  const username = signed.account.username
  // A HEAD READS AND NOTHING MORE: a probe must not make rooms (a sandbox's first GET does).
  if (ctx.method !== 'HEAD') ctx.v2.rooms.openAll(username)
  v2Json(ctx.response, 200, { rooms: ctx.v2.rooms.viewsFor(username) })
}

/** What every change asks before its body is read: the caller may change things, the room is theirs to, and the hour has room. */
function mayChange(ctx: V2Context, signed: Signed, id: string, need: 'member' | 'owner'): boolean {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (refusedAsSandbox(response, signed.device)) return false
  // As a guest pass is refused: an account under "Not me" lets nobody in anywhere until its password changes.
  if (v2.factors.store.mustChangePassword(username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return false
  }
  const gated = v2.rooms.gate(username, id, need)
  if (!gated.ok) {
    refuseRoom(ctx, gated)
    return false
  }
  if (!v2.limits.rooms.take(`rooms|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return false
  }
  return true
}

async function bodyOf(ctx: V2Context): Promise<Record<string, unknown> | null> {
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (body.ok) return body.value
  refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
  return null
}

async function putMembers(ctx: V2Context, signed: Signed, id: string): Promise<void> {
  if (!mayChange(ctx, signed, id, 'owner')) return
  const body = await bodyOf(ctx)
  if (body === null) return
  // Asked again after the body: the room may have ended, or been handed on, while it was read.
  const out = ctx.v2.rooms.setMembers(signed.account.username, id, body.usernames)
  if (out.ok) v2Json(ctx.response, 200, roomView(out.room))
  else refuseRoom(ctx, out)
}

async function putOwner(ctx: V2Context, signed: Signed, id: string): Promise<void> {
  if (!mayChange(ctx, signed, id, 'owner')) return
  const body = await bodyOf(ctx)
  if (body === null) return
  const out = ctx.v2.rooms.setOwner(signed.account.username, id, body.username)
  if (out.ok) v2Json(ctx.response, 200, roomView(out.room))
  else refuseRoom(ctx, out)
}

function leaveRoom(ctx: V2Context, signed: Signed, id: string): void {
  if (!mayChange(ctx, signed, id, 'member')) return
  const out = ctx.v2.rooms.leave(signed.account.username, id)
  if (out.ok) noContent(ctx.response)
  else refuseRoom(ctx, out)
}

type Asked = 'list' | 'members' | 'owner' | 'leave'

function asked(method: string, rest: readonly string[]): Asked | null {
  if (rest.length === 2 && rest[0] === 'me' && rest[1] === 'rooms' && (method === 'GET' || method === 'HEAD')) return 'list'
  if (rest[0] !== 'rooms') return null
  if (rest.length === 3 && rest[2] === 'members' && method === 'PUT') return 'members'
  if (rest.length === 3 && rest[2] === 'owner' && method === 'PUT') return 'owner'
  if (rest.length === 4 && rest[2] === 'members' && rest[3] === 'me' && method === 'DELETE') return 'leave'
  return null
}

/** Answers true when it claimed the request; claimed ahead of `/v2/me`, which would swallow `/v2/me/rooms`. */
export function handleRoomRoute(ctx: V2Context, rest: readonly string[]): boolean {
  const what = asked(ctx.method, rest)
  if (what === null) return false
  const fromConsole = ctx.via !== 'auth' && consoleMayAskRooms(ctx.method === 'HEAD' ? 'GET' : ctx.method, `/v2/${rest.join('/')}`)
  const signed = signedIn(ctx.request, ctx.v2, 'any', { console: fromConsole })
  if (signed === null) {
    refuse(ctx.response, 401, 'unauthenticated')
    return true
  }
  ctx.response.setHeader('cache-control', 'private, no-store')
  if (what === 'list') {
    listRooms(ctx, signed)
    return true
  }
  const id = ctx.decode(rest[1]) ?? ''
  if (!isRoomId(id)) {
    refuse(ctx.response, 404, 'not_found')
    return true
  }
  if (what === 'members') void putMembers(ctx, signed, id)
  else if (what === 'owner') void putOwner(ctx, signed, id)
  else leaveRoom(ctx, signed, id)
  return true
}
