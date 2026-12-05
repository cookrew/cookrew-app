import { readJsonBody } from './http'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import { isSandbox } from './v2-accounts'
import { factorError } from './v2-factor-copy'
import { v2Error } from './v2-copy'
import { refuse, signedIn, v2Json, type Signed, type V2Context } from './v2-http'
import { isSandboxHost } from './v2-sandbox'

/**
 * GUESTS IN A SANDBOX (S6) — OTHER ACCOUNTS, INVITED INTO ONE SANDBOX DEVICE.
 *
 * A sandbox is a microVM the owner's machine runs (v2-sandbox.ts). The owner
 * may let other people into exactly that one device — a shared room — and
 * into nothing else of theirs. Three routes, each answering one question:
 *
 *   PUT  /v2/me/sandboxes/:id/guests  { usernames }  who may come in (the owner's machine)
 *   GET  /v2/me/guest-of                             which rooms am I invited to (the guest)
 *   POST /v2/guest-pass  { owner, deviceId }         let me in, for ten minutes (the guest)
 *
 * WHAT A GUEST HOLDS IS A PASS, NOT A PLACE ON THE ACCOUNT. A guest is never a
 * device of the owner's account: no session, no row in Devices. The pass is a
 * registry-signed statement in its own scope (`guest`, v2-tokens.ts), bound
 * to the guest's own device key and sitting, which the sandbox checks offline
 * against /v2/keys as any machine checks a pass. The canvas relay carries a
 * listed guest's requests to that one sandbox (v2-canvas-relay.ts); the pass
 * is what the sandbox itself admits.
 *
 * TAKING A GUEST OFF THE LIST STOPS NEW PASSES AT ONCE and the relay at once;
 * a pass already minted lives out its ten minutes, which is why it is ten.
 */

const SMALL_BODY = 16 * 1024
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** PUT /v2/me/sandboxes/:deviceId/guests — the same caller as a teardown: a proved machine that is not a sandbox. */
export async function putSandboxGuests(ctx: V2Context, signed: Signed, rawId: string): Promise<void> {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (!isSandboxHost(signed.device)) {
    refuse(response, 403, 'not_sandbox_host')
    return
  }
  // The same gate the room routes keep: an account under "Not me" lets nobody in anywhere until its password changes.
  if (v2.factors.store.mustChangePassword(username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  if (!v2.limits.sandboxGuests.take(`sandbox-guests|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const deviceId = rawId.toLowerCase()
  // A room handed to a member is that member's to fill (v2-rooms.ts): the host's machine no longer names its guests.
  const room = v2.rooms.forDevice(deviceId)
  if (room !== null && room.account === username && room.state !== 'open') {
    refuse(response, 409, 'room_ended')
    return
  }
  if (room !== null && room.account === username && room.owner !== username) {
    v2Json(response, 403, { error: 'not_owner', message: 'This room was handed to someone else: they choose who is in it now.' })
    return
  }
  const out = v2.accounts.setSandboxGuests(username, deviceId, body.value.usernames)
  if (out.ok) {
    v2Json(response, 200, { deviceId, guests: out.guests })
    return
  }
  /*
   * `unknown_user` NAMES WHICH USERNAMES NOBODY HOLDS, and so tells the caller
   * which names exist (review L4, left as it is on purpose). Usernames are
   * public already — GET /v2/accounts/:name answers the same question to
   * anyone — and this route is only a proved machine's of its own account,
   * at sixty an hour, so it is a slower way to ask what is already askable.
   */
  if (out.reason === 'not_found') refuse(response, 404, 'not_found')
  else if (out.reason === 'unknown_user' || out.reason === 'guest_full') v2Json(response, 400, { ...v2Error(out.reason), usernames: out.usernames })
  else refuse(response, 400, 'bad_guests')
}

/**
 * GET /v2/me/guest-of — every sandbox, of any account, that lists the caller.
 * Any device of the guest may ask. `online` is whether the room is holding its
 * relay line now, read from the relay's own presence when this registry has
 * one, and left out when it does not.
 */
export function guestOf(ctx: V2Context, signed: Signed): void {
  const rooms = ctx.v2.accounts.guestRoomsOf(signed.account.username).map((room) => {
    const online = ctx.presence?.(room.owner).get(room.deviceId)?.online
    return { ...room, ...(online === undefined ? {} : { online }) }
  })
  ctx.response.setHeader('cache-control', 'private, no-store')
  v2Json(ctx.response, 200, { rooms })
}

/**
 * POST /v2/guest-pass { owner, deviceId } — TEN MINUTES IN ONE ROOM.
 *
 * NOT_GUEST IS ONE ANSWER for a device that lists someone else, a device that
 * is not a sandbox, a device that does not exist and an owner nobody is:
 * a signed-in stranger must not be able to learn which sandboxes exist by
 * asking. A sandbox is nobody's guest (it enters no machine, v2-sandbox.ts),
 * and a guest whose own account is under "Not me" gets nothing until the
 * password changes.
 */
async function issueGuestPass(ctx: V2Context, signed: Signed): Promise<void> {
  const { response, v2 } = ctx
  const { account, claims, device } = signed
  if (isSandbox(device)) {
    refuse(response, 403, 'sandbox_device')
    return
  }
  if (v2.factors.store.mustChangePassword(account.username)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  // As a paired device's pass is limited: a guest asks once a visit, not a stream.
  if (!v2.factors.options.take(`guest-pass|${device.id}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const owner = typeof body.value.owner === 'string' ? body.value.owner.trim().toLowerCase() : ''
  const deviceId = typeof body.value.deviceId === 'string' ? body.value.deviceId.toLowerCase() : ''
  const room = DEVICE.test(deviceId) ? v2.accounts.guestRoom(account.username, deviceId) : null
  if (room === null || room.owner !== owner) {
    refuse(response, 403, 'not_guest')
    return
  }
  const jkt = jwkThumbprint(device.jwk)
  if (jkt === null) {
    refuse(response, 400, 'bad_device')
    return
  }
  const sitting = v2.accounts.session(account.username, claims.jti)?.sitting ?? claims.jti
  const minted = v2.tokens.mintGuestPass(account.username, room.owner, room.deviceId, device.id, jkt, sitting)
  response.setHeader('cache-control', 'private, no-store')
  v2Json(response, 201, { pass: minted.token, exp: minted.exp })
}

/** `/v2/guest-pass`, claimed by the router ahead of `/v2/me`. False for anything else. */
export function handleGuestRoute(ctx: V2Context, rest: readonly string[]): boolean {
  if (!(rest.length === 1 && rest[0] === 'guest-pass' && ctx.method === 'POST')) return false
  // The console too (console-scope.ts lets it ask this): a Room's member on console.cookrew.dev is a device of theirs.
  const signed = signedIn(ctx.request, ctx.v2, 'any', { console: true })
  if (signed === null) {
    refuse(ctx.response, 401, 'unauthenticated')
    return true
  }
  void issueGuestPass(ctx, signed)
  return true
}
