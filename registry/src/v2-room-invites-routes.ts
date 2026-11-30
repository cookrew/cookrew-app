import type { IncomingMessage } from 'node:http'
import { consoleMayAskRoomInvites } from './console-scope'
import { readJsonBody } from './http'
import { factorError } from './v2-factor-copy'
import { noContent, refuse, signedIn, v2Json, type Signed, type V2Context } from './v2-http'
import type { InviteRefusal } from './v2-room-invites'
import { isRoomId, roomView } from './v2-rooms'
import { refuseRoom } from './v2-rooms-routes'
import { refusedAsSandbox } from './v2-sandbox'

/**
 * ROOM INVITE LINKS — THE ROUTES (src/shared/room-invites.ts, "registry routes").
 *
 *   POST   /v2/rooms/:id/invites          { expiresInHours? }  the owner makes a link
 *   DELETE /v2/rooms/:id/invites/:token                        the owner takes one back
 *   GET    /v2/room-invites/:token                             anyone signed in: which room it opens
 *   POST   /v2/room-invites/:token        { accept: true }     anyone signed in: join it
 *
 * Any signed-in device of a person, console sessions included (console-scope.ts
 * lists exactly these four). A sandbox makes no link, and joins no room by one:
 * it is entered, and never enters. A hosted sandbox asks none of these
 * (hosted-scope.ts).
 *
 * A LINK IS NOT SPENT BY ONE USE: it stays good until it expires or its owner
 * revokes it, which they may do at any time (v2-room-invites.ts).
 *
 * Minting counts thirty an hour per account, once the room and the caller's
 * standing in it are known good; joining counts sixty an hour per account,
 * every attempt, so a link is not something to guess at.
 */

const SMALL_BODY = 16 * 1024

/** For a token that opens nothing: not the room's sentence, the link's. */
const NO_SUCH_INVITE = 'That invite link does not open anything any more. Ask the room’s owner for a new one.'

function refuseInvite(ctx: V2Context, out: InviteRefusal, byToken: boolean): void {
  if (out.reason === 'invite_expired') {
    refuse(ctx.response, 410, 'invite_expired')
    return
  }
  if (out.reason === 'bad_invite') {
    refuse(ctx.response, 400, 'bad_invite')
    return
  }
  if (out.reason === 'not_found' && byToken) {
    v2Json(ctx.response, 404, { error: 'not_found', message: NO_SUCH_INVITE })
    return
  }
  refuseRoom(ctx, out)
}

/** No body at all reads as `{}`: minting's body is optional. */
const hasBody = (request: IncomingMessage): boolean => {
  const length = request.headers['content-length']
  return request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0')
}

async function bodyOf(ctx: V2Context, optional: boolean): Promise<Record<string, unknown> | null> {
  if (optional && !hasBody(ctx.request)) return {}
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (body.ok) return body.value
  refuse(ctx.response, body.reason === 'too_large' ? 413 : 400, 'malformed')
  return null
}

/** An account under "Not me" lets nobody in anywhere, and enters nothing new, until its password changes. */
function standsDown(ctx: V2Context, signed: Signed): boolean {
  if (!ctx.v2.factors.store.mustChangePassword(signed.account.username)) return false
  v2Json(ctx.response, 403, factorError('password_change_required'))
  return true
}

async function mint(ctx: V2Context, signed: Signed, id: string): Promise<void> {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (refusedAsSandbox(response, signed.device) || standsDown(ctx, signed)) return
  const gated = v2.rooms.gate(username, id, 'owner')
  if (!gated.ok) {
    refuseInvite(ctx, gated, false)
    return
  }
  if (!v2.limits.roomInvites.take(`room-invites|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  const body = await bodyOf(ctx, true)
  if (body === null) return
  // Asked again after the body: the room may have ended, or been handed on, while it was read.
  const out = v2.roomInvites.mint(username, id, body.expiresInHours)
  if (out.ok) v2Json(response, 201, out.invite)
  else refuseInvite(ctx, out, false)
}

/** Revoking takes trust away, so it is open to an owner under "Not me" too. */
function revoke(ctx: V2Context, signed: Signed, id: string, token: string): void {
  if (refusedAsSandbox(ctx.response, signed.device)) return
  const out = ctx.v2.roomInvites.revoke(signed.account.username, id, token)
  if (out.ok) noContent(ctx.response)
  else refuseInvite(ctx, out, false)
}

function preview(ctx: V2Context, signed: Signed, token: string): void {
  const out = ctx.v2.roomInvites.preview(signed.account.username, token)
  if (out.ok) v2Json(ctx.response, 200, out.preview)
  else refuseInvite(ctx, out, true)
}

async function accept(ctx: V2Context, signed: Signed, token: string): Promise<void> {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (refusedAsSandbox(response, signed.device) || standsDown(ctx, signed)) return
  if (!v2.limits.roomInviteAccepts.take(`room-invite-accepts|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  const body = await bodyOf(ctx, false)
  if (body === null) return
  // A confirmation, said in so many words: a stray POST is no "yes".
  if (body.accept !== true) {
    refuse(response, 400, 'malformed')
    return
  }
  const out = v2.roomInvites.accept(username, token)
  if (out.ok) v2Json(response, 200, roomView(out.room))
  else refuseInvite(ctx, out, true)
}

type Asked = 'mint' | 'revoke' | 'preview' | 'accept'

function asked(method: string, rest: readonly string[]): Asked | null {
  if (rest[0] === 'rooms' && rest[2] === 'invites') {
    if (rest.length === 3 && method === 'POST') return 'mint'
    if (rest.length === 4 && method === 'DELETE') return 'revoke'
    return null
  }
  if (rest[0] === 'room-invites' && rest.length === 2) {
    if (method === 'GET') return 'preview'
    if (method === 'POST') return 'accept'
  }
  return null
}

/** Answers true when it claimed the request. */
export function handleRoomInviteRoute(ctx: V2Context, rest: readonly string[]): boolean {
  const what = asked(ctx.method, rest)
  if (what === null) return false
  const fromConsole = ctx.via !== 'auth' && consoleMayAskRoomInvites(ctx.method, `/v2/${rest.join('/')}`)
  const signed = signedIn(ctx.request, ctx.v2, 'any', { console: fromConsole })
  if (signed === null) {
    refuse(ctx.response, 401, 'unauthenticated')
    return true
  }
  ctx.response.setHeader('cache-control', 'private, no-store')
  if (what === 'preview' || what === 'accept') {
    // A token the registry never minted is simply unknown: the store is asked with its hash or not at all.
    const token = ctx.decode(rest[1]) ?? ''
    if (what === 'preview') preview(ctx, signed, token)
    else void accept(ctx, signed, token)
    return true
  }
  const id = ctx.decode(rest[1]) ?? ''
  if (!isRoomId(id)) {
    refuse(ctx.response, 404, 'not_found')
    return true
  }
  if (what === 'mint') void mint(ctx, signed, id)
  else revoke(ctx, signed, id, ctx.decode(rest[3]) ?? '')
  return true
}
