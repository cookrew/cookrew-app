import { readJsonBody } from './http'
import {
  clearedCookie,
  cookie,
  head,
  noContent,
  refuse,
  writeOriginOk,
  signedIn,
  v2Json,
  asking,
  overloaded,
  type V2Context
} from './v2-http'
import { handleCertRoute } from './v2-cert-routes'
import { handleSeatRoute, mySeats } from './v2-seat-routes'
import { listEvents, listRequests } from './v2-requests'
import { handleMigrateRoute, legacyHolds, refuseIfLegacy } from './v2-migrate-routes'
import { isSandbox, type V2Account, type V2Desktop, type V2Device } from './v2-accounts'
import { refusedAsSandbox, removeSandbox } from './v2-sandbox'
import { guestOf, handleGuestRoute, putSandboxGuests } from './v2-guests'
import { handleCloudRoute } from './v2-cloud-routes'
import { handleRoomRoute } from './v2-rooms-routes'
import { handleRoomInviteRoute } from './v2-room-invites-routes'
import { hostedView, isHosted } from './hosted-scope'
import type { HostedMark } from '../../src/shared/cloud'
import { reachRefusal, readReach } from './v2-reach'
import { fleetRow } from './v2-fleet'
import { verifyHelloClaim } from './hello-verify'
import { callerAddress } from './v2-limiter'
import { passwordGate } from './v2-hash-gate'
import { v2Error, type V2Error } from './v2-copy'
import { factorError } from './v2-factor-copy'
import { createFactorState, type FactorState } from './v2-factor-state'
import { handleFactorRoute, signInWithLadder } from './v2-factor-routes'
import { handleJoinRoute } from './v2-join'
import { handleRenewRoute } from './v2-renew'
import { answerFresh, heldWhenFresh, mayGuessPassword, readAndStepUp } from './v2-step-up'
import { handleOAuthRoute } from './v2-oauth-routes'
import { linkedView } from './v2-links'
import { deleteAccount } from './v2-delete'
import { handlePushRoute } from './v2-push-routes'
import { handleRelayPassRoute } from './v2-relay-pass-route'
import { handleRelayNodesRoute } from './v2-relay-nodes-route'
import { configuredNodes, readReachNodes, type ConfiguredOrigins } from './v2-reach-nodes'
import { handleAuthRoute } from './v2-auth-routes'
import { consoleMayAsk } from './console-scope'
import { authorizeSession } from './auth-finish'
import { setupForNewAccount } from './v2-second-step'
import { tokenExpiry } from './v2-session-age'
import { SESSION_TTL_MS } from './v2-tokens'
import { deviceFor } from './v2-factor-http'
import { grantOptions, issueGrant, issueMachineGrant, issuePhoneGrant, issueWatchGrant, setFirstPassword } from './v2-device-grant'

/**
 * IDENTITY v2 — THE ACCOUNT ROUTES.
 *
 * Everything under /v2 that is about a PERSON: claiming a username, signing
 * in, the devices attached to it, and /me. The plumbing every route shares
 * (who is asking, how an answer is written) is in v2-http; the seats a person
 * holds at other people's doors are in v2-seat-routes, mounted below.
 *
 * The old /v1 routes keep working for the accounts that already exist; the
 * two only ever meet at `accountOf`, which now answers for either.
 */

export {
  SESSION_COOKIE,
  createV2,
  signedIn,
  sessionTokenOf,
  v2AccountOf,
  type Signed,
  type V2Context,
  type V2Identity,
  type V2Options
} from './v2-http'

/** Bodies: an account or a session is small; a profile carries a picture. */
const SMALL_BODY = 16 * 1024
const PROFILE_BODY = 192 * 1024

// ── the router ───────────────────────────────────────────────────────────

/** Answers true when it claimed the request; /v2 is owned entirely by these two files. */
export function handleV2Route(ctx: V2Context): boolean {
  if (ctx.parts[0] !== 'v2') return false
  const { method, parts, response } = ctx
  const writes = method !== 'GET' && method !== 'HEAD'
  if (writes && !writeOriginOk(ctx)) {
    refuse(response, 403, 'bad_origin')
    return true
  }
  const rest = parts.slice(1)

  // The one sign-in page's own routes: opening a request, its proof, the code.
  if (handleAuthRoute(ctx, rest)) return true
  // Third-party sign-in, first because `/v2/me` below would swallow its
  // `/v2/me/links/…`. It answers false for every path it does not own.
  if (handleOAuthRoute(ctx, rest)) return true
  // PHASE 4, in one line and ahead of everything: the ladder's routes live
  // under /v2/sessions/… and /v2/me/… , and `/v2/me` below would swallow the
  // second half of them. It answers false for every path it does not own.
  if (handleFactorRoute(ctx)) return true
  // Joining by code, for the same reason and in the same place: `/v2/me`
  // below would swallow `/v2/me/join-codes`.
  if (handleJoinRoute(ctx, rest)) return true
  // Renewal sits beside the ladder for the same reason: `/v2/sessions/:id`
  // below would read `renew` as a pending's uuid and answer 404 for it.
  if (handleRenewRoute(ctx, rest)) return true
  // Phone push, for the same reason: `/v2/me` below would swallow `/v2/me/push/…`.
  if (handlePushRoute(ctx, rest)) return true
  // A standalone relay's pass, for the same reason: `/v2/me` below would swallow `/v2/me/relay-pass`.
  if (handleRelayPassRoute(ctx, rest)) return true
  // And the list of those relays, for the same reason.
  if (handleRelayNodesRoute(ctx, rest)) return true
  // A guest's pass into somebody else's sandbox (v2-guests.ts).
  if (handleGuestRoute(ctx, rest)) return true
  // Cookrew Cloud (v2-cloud-routes.ts): `/v2/me` below would swallow its `/v2/me/official-models` and `/v2/me/cloud-sandboxes`.
  if (handleCloudRoute(ctx, rest)) return true
  // Rooms (v2-rooms-routes.ts): `/v2/me` below would swallow `/v2/me/rooms`.
  if (handleRoomRoute(ctx, rest)) return true
  // A room's invite links (v2-room-invites-routes.ts): /v2/rooms/:id/invites… and /v2/room-invites/:token.
  if (handleRoomInviteRoute(ctx, rest)) return true

  if (rest.length === 1 && rest[0] === 'keys' && method === 'GET') {
    // The account's ids alone: model passes taken back are their own list (/v2/keys/models, v2-cloud-routes.ts).
    v2Json(response, 200, { jwk: ctx.v2.tokens.publicKeyJwk(), revoked: ctx.v2.accounts.revokedIds() })
    return true
  }
  if (rest.length === 1 && rest[0] === 'accounts' && method === 'POST') {
    void claimAccount(ctx)
    return true
  }
  if (rest.length === 2 && rest[0] === 'accounts' && (method === 'GET' || method === 'HEAD')) {
    lookUpAccount(ctx, ctx.decode(rest[1]) ?? '')
    return true
  }
  if (rest.length === 1 && rest[0] === 'sessions' && method === 'POST') {
    void openSession(ctx)
    return true
  }
  if (rest.length === 2 && rest[0] === 'sessions' && rest[1] === 'current' && (method === 'DELETE' || method === 'POST')) {
    signOut(ctx)
    return true
  }
  if (rest.length === 1 && rest[0] === 'recovery' && method === 'POST') {
    void redeemRecovery(ctx)
    return true
  }
  if (rest.length === 1 && rest[0] === 'verify-hello' && method === 'POST') {
    void checkHello(ctx)
    return true
  }
  if (rest.length === 2 && rest[0] === 'names' && method === 'GET') {
    lookUpName(ctx, ctx.decode(rest[1]) ?? '')
    return true
  }
  if (rest[0] === 'me') {
    void mine(ctx, rest.slice(1))
    return true
  }
  // Phase 6 — a handle from before passwords, becoming an account. Its own file.
  if (handleMigrateRoute(ctx, rest)) return true
  // Seats — a person at somebody else's door. Its own file, same plumbing.
  if (handleSeatRoute(ctx, rest)) return true
  refuse(response, 404, 'not_found')
  return true
}

// ── /v2/accounts ─────────────────────────────────────────────────────────

async function claimAccount(ctx: V2Context): Promise<void> {
  const { response, v2 } = ctx
  if (overloaded(response)) return
  const who = asking(ctx)
  if (!v2.limits.accounts.take(`claim|${who}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  // A NAME A KEY ALREADY HOLDS IS NOT FREE (phase 6), and it is refused here
  // — before anything is created — because a handle serving live doors being
  // minted as a stranger's account is the one mistake this migration cannot
  // take back.
  if (refuseIfLegacy(ctx, body.value.username)) return
  const out = await v2.accounts.create({
    username: body.value.username,
    password: body.value.password,
    device: deviceFor(ctx, body.value.device)
  })
  if (!out.ok) {
    const username = typeof body.value.username === 'string' ? body.value.username : undefined
    refuse(response, out.reason === 'taken' ? 409 : 400, out.reason, username)
    return
  }
  /**
   * THE ACCOUNT EXISTS; ITS FIRST SESSION WAITS (auth UX 2026-11-09). A
   * password is the first step only, so a new account sets up a passkey or an
   * authenticator — and saves its recovery codes — before anything signs in.
   * An app that cannot (0.5.x) reads the 403's sentence: finish at
   * auth.cookrew.dev, or update.
   */
  if (v2.secondStep === 'legacy') {
    legacyClaimSession(ctx, out.account.username, out.device.id)
    return
  }
  setupForNewAccount(ctx, out.account.username, deviceFor(ctx, body.value.device))
}

/** The claim's answer before the ruling, for V2Options.secondStep === 'legacy' only. */
function legacyClaimSession(ctx: V2Context, username: string, deviceId: string): void {
  const { v2, response } = ctx
  if (ctx.auth !== undefined) {
    authorizeSession(ctx, ctx.auth.request, username, deviceId, true, { codes: true, verifiedBy: 'password', firstFactor: 'password' })
    return
  }
  const session = v2.accounts.startSession(username, deviceId, { verifiedBy: 'password' })
  if (session === null) {
    refuse(response, 500, 'malformed')
    return
  }
  const minted = v2.tokens.mintSession(username, deviceId, session.jti)
  v2Json(response, 201, { username, deviceId, session: { token: minted.token, exp: minted.exp } }, { 'set-cookie': cookie(minted.token) })
}

/**
 * IS THIS NAME FREE — the question the register sheet asks on every keystroke.
 * A HEAD, so the answer is a status and nothing else, and a GET for the public
 * profile: a name, a display name and a face. Never a device: what somebody
 * signs in with is not a public fact about them.
 */
function lookUpAccount(ctx: V2Context, username: string): void {
  if (!ctx.v2.limits.lookups.take(`look|${asking(ctx)}`)) {
    if (ctx.method === 'HEAD') {
      head(ctx.response, 429)
      return
    }
    refuse(ctx.response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  const profile = ctx.v2.accounts.publicProfile(username)
  if (ctx.method === 'HEAD') {
    // Taken covers a name a v1 key holds with no account behind it yet: the
    // sheet must never call it free, whatever it goes on to say about it.
    // A deleted name is not taken: it is nobody's, for good, and no sign-in reaches
    // it. The GET below says the same, so this tells a caller nothing new.
    if (ctx.v2.accounts.isRetired(username)) {
      head(ctx.response, 410)
      return
    }
    // A provider's reserved name is never free either (v2-accounts.ts · isReserved).
    const free = profile === null && !legacyHolds(ctx, username) && !ctx.v2.accounts.isReserved(username)
    head(ctx.response, free ? 404 : 200)
    return
  }
  if (profile === null) {
    // A Mac that missed the delete asks here, so it can let the account go.
    if (ctx.v2.accounts.isRetired(username)) refuse(ctx.response, 410, 'account_deleted')
    else refuse(ctx.response, 404, 'not_found')
    return
  }
  v2Json(ctx.response, 200, profile)
}

// ── /v2/sessions ─────────────────────────────────────────────────────────

async function openSession(ctx: V2Context): Promise<void> {
  const { response, v2 } = ctx
  if (overloaded(response)) return
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const who = asking(ctx)
  const named = typeof body.value.username === 'string' ? body.value.username.trim().toLowerCase() : ''
  // Keyed by name AND address: one person fumbling their own password must not
  // be able to lock a stranger out of theirs, and a burst from one machine
  // against many names must not be free either.
  if (!v2.limits.sessions.take(`signin|${named}|${who}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  /**
   * PHASE 4'S SEAM, filled. The password is checked and then the ladder
   * decides: a session for an account with no factors on a device it knows,
   * and otherwise a 401 naming the ways this account can finish.
   *
   * The device is NOT attached here any more. It travels with the pending
   * record and is attached only when a rung is climbed — a password alone
   * putting a new device on an account is the thing the ladder exists to
   * stop.
   */
  await signInWithLadder(ctx, body.value)
}

function signOut(ctx: V2Context): void {
  // A console session ends itself here too, as any session does, and so does a phone not kept yet.
  const signed = signedIn(ctx.request, ctx.v2, 'any', { console: ctx.via !== 'auth', pending: true })
  if (signed !== null) ctx.v2.accounts.closeSession(signed.account.username, signed.claims.jti)
  // 204 either way: signing out of a session that has already ended is not an
  // error, and telling a caller which it was leaks whether a token was live.
  noContent(ctx.response, { 'set-cookie': clearedCookie() })
}

async function redeemRecovery(ctx: V2Context): Promise<void> {
  const { response, v2 } = ctx
  if (overloaded(response)) return
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const who = asking(ctx)
  const named = typeof body.value.username === 'string' ? body.value.username.trim().toLowerCase() : ''
  if (!v2.limits.sessions.take(`signin|${named}|${who}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  /**
   * "NOT ME" LOCKS THIS DOOR TOO.
   *
   * Phase 4's ladder refuses the password until it changes; this route is a
   * code and a device with no password at all, and the codes usually come off
   * the same screen the password was phished from. Leaving it open would
   * leave the alarm with a door beside it. The owner is not stranded: they
   * still hold the sitting they answered "not me" from.
   */
  if (v2.factors.store.mustChangePassword(named)) {
    v2Json(response, 403, factorError('password_change_required'))
    return
  }
  // Spent BEFORE the device is looked at: a code that was read out is gone
  // whether or not the rest of the request was well formed.
  if (!v2.accounts.useRecoveryCode(named, body.value.code)) {
    refuse(response, 401, 'bad_credentials')
    return
  }
  const attached = v2.accounts.attachDevice(named, deviceFor(ctx, body.value.device))
  if (!attached.ok) {
    refuse(response, attached.reason === 'bad_device' ? 400 : 401, attached.reason)
    return
  }
  // A recovery code is the rescue: a whole sign-in, as before the ruling.
  if (ctx.auth !== undefined) {
    authorizeSession(ctx, ctx.auth.request, attached.account.username, attached.device.id, attached.account.passwordless !== true, { verifiedBy: 'recovery' })
    return
  }
  const session = v2.accounts.startSession(named, attached.device.id, { verifiedBy: 'recovery' })
  if (session === null) {
    refuse(response, 500, 'malformed')
    return
  }
  const minted = v2.tokens.mintSession(named, attached.device.id, session.jti, tokenExpiry(session, v2.now(), SESSION_TTL_MS))
  v2Json(
    response,
    201,
    { token: minted.token, exp: minted.exp, deviceId: attached.device.id },
    { 'set-cookie': cookie(minted.token) }
  )
}

// ── /v2/names/<host> ─────────────────────────────────────────────────────

/** A hostname as a resolver would send it: labels of letters, digits and hyphens. */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

/**
 * IS THE ZONE ANSWERING THIS NAME RIGHT NOW? One bit, for the phone.
 *
 * The companion's probes fail as a bare TypeError whether the browser refused
 * by policy or the resolver said "no such name", and on 2026-10-04 it told
 * the owner the former over five days of the latter. The zone is the
 * authority on its own names, and a page on cookrew.dev can always reach
 * cookrew.dev — so the question is answered here, over HTTPS, instead of
 * being guessed from a stopwatch on the phone.
 *
 * PUBLIC, because the answer is public: anyone with `dig` gets the same bit
 * from port 53. RATE LIMITED with verify-hello's budget, because a question
 * against many names must not be free either. ONLY NAMES UNDER THE ZONE: a
 * question about anything else is malformed, not "dead" — the phone reads
 * 200 as a verdict and everything else as "could not ask".
 */
function lookUpName(ctx: V2Context, host: string): void {
  const { response, v2 } = ctx
  if (ctx.names === undefined) {
    refuse(response, 404, 'not_found')
    return
  }
  // Shape before budget: a malformed question costs a regex, not a lookup,
  // and must not spend the caller's allowance on nothing.
  const name = host.trim().toLowerCase().replace(/\.$/, '')
  if (name.length > 253 || !HOSTNAME.test(name) || !name.endsWith(`.${ctx.names.zone}`)) {
    refuse(response, 400, 'malformed')
    return
  }
  const who = callerAddress(ctx.request.headers, ctx.request.socket.remoteAddress)
  if (!v2.limits.hello.take(`names|${who}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  v2Json(response, 200, { live: ctx.names.lookup(name).live }, { 'cache-control': 'no-store' })
}

// ── /v2/verify-hello ─────────────────────────────────────────────────────

/**
 * DID THAT REPLY COME FROM MY MAC?
 *
 * The page probes an address and gets back `{deviceId, nonce, sig}`. It cannot
 * check that signature itself — the device's public key is a fact the registry
 * holds — so it asks here, and gets one bit back.
 *
 * ONE BIT FOR A STRANGER, A REASON FOR YOUR OWN. A device this account does
 * not have is `{ok:false}` and nothing more — a richer answer there would let
 * a signed-in caller learn which device ids exist on other accounts. For a
 * device the account DOES hold, the refusal is named — `stale`, `replayed`,
 * `wrong_origin`, `bad_signature` — because those are different events and a
 * companion that cannot tell a two-minute clock drift from an attacker on the
 * wire cannot report either. The names describe the caller's own device to
 * the caller, which is a fact they already have.
 */
async function checkHello(ctx: V2Context): Promise<void> {
  const { response, v2 } = ctx
  const who = callerAddress(ctx.request.headers, ctx.request.socket.remoteAddress)
  if (!v2.limits.hello.take(`hello|${who}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '60' })
    return
  }
  // The console checks a machine's hello before it trusts a direct path to it: its kind of session asks this.
  const signed = signedIn(ctx.request, v2, 'any', { console: ctx.via !== 'auth' })
  if (signed === null) {
    refuse(response, 401, 'unauthenticated')
    return
  }
  const body = await readJsonBody(ctx.request, SMALL_BODY)
  if (!body.ok) {
    refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
    return
  }
  const deviceId = typeof body.value.deviceId === 'string' ? body.value.deviceId.toLowerCase() : ''
  const device = signed.account.devices.find((d) => d.id === deviceId) ?? null
  if (device === null) {
    v2Json(response, 200, { ok: false })
    return
  }
  const desktop = signed.account.desktops.find((d) => d.deviceId === deviceId) ?? null
  const verdict = verifyHelloClaim({
    jwk: device.jwk,
    deviceId,
    reach: desktop?.reach ?? null,
    claim: body.value,
    now: Date.now(),
    burn: v2.helloNonces
  })
  v2Json(response, 200, verdict.ok ? { ok: true } : { ok: false, reason: verdict.reason })
}

// ── /v2/me ───────────────────────────────────────────────────────────────

/**
 * A DESKTOP, AS ITS OWN ACCOUNT SEES IT — name, workspaces and reach card.
 *
 * The reach card is the whole difference between this and the public profile,
 * which carries neither: an address is a fact about a machine that only the
 * person who owns it may read. `publicProfile` never touches this shape, and
 * that is on purpose rather than by omission.
 */
export function desktopBody(desktop: V2Desktop, names = false, origins: ConfiguredOrigins = null): Record<string, unknown> {
  return {
    deviceId: desktop.deviceId,
    name: desktop.name,
    workspaces: desktop.workspaces,
    /**
     * THE DOORS THIS MAC HOLDS (V3-18). Always an array, never absent: the
     * save sheet asks "who else holds this slug" on every save, and a client
     * that had to treat a missing field as "none" would read an older
     * registry's silence as an answer.
     */
    doors: desktop.doors ?? [],
    reach: desktop.reach ?? null,
    /**
     * REACH v2.1. Does a trusted name exist for this Mac right now?
     *
     * OUTSIDE THE SIGNED CARD, on purpose. The card is signed by the desktop
     * over exactly the members `cardOf` names, and a field the registry adds
     * inside it would break every signature check on the phone. This is the
     * registry's own fact — only it knows whether an ACME order finished — so
     * it sits beside the card, where a reader can use it and a verifier can
     * ignore it.
     */
    names,
    /**
     * THE RELAY NODE LINES THIS MAC SAID IT HOLDS (v2-reach-nodes.ts), beside
     * the card for the same reason `names` is. Always an array; only nodes
     * this registry still lists, at the origin it lists them on.
     */
    nodes: configuredNodes(desktop.nodes, origins),
    updatedAt: desktop.updatedAt
  }
}

/**
 * WHAT AN ACCOUNT HAS, on the body every client already reads.
 *
 * The desktop's Security card asks /v2/me and nothing else, so a body without
 * this could only be read as "an older registry, nothing enrolled" — and an
 * account with a live authenticator showed as having none, for ever. It is a
 * posture and never a secret: a passkey's name and when it arrived, whether an
 * authenticator is active, and whether "not me" is still waiting on a password
 * change.
 */
export interface FactorPosture {
  passkeys: readonly { id: string; name: string; addedAt: number }[]
  totp: boolean
  mustChangePassword: boolean
}

export const NO_FACTORS: FactorPosture = { passkeys: [], totp: false, mustChangePassword: false }

/**
 * `{ sandbox: { by, at } }` for a sandbox of this account, else nothing: the
 * host that vouched for it and when, so a client can say "Sandbox on <host>".
 * Owner-only, like the rows it is spread into; `publicProfile` carries none.
 * A sandbox a provider hosts (Cookrew Cloud) carries `hostedBy` too: `by` is
 * then the provider's machine, so a client says "Sandbox on Cookrew Cloud".
 */
function sandboxRow(device: V2Device | undefined): {
  sandbox?: { by: string; at: number; guests?: readonly string[]; hostedBy?: HostedMark; roomId?: string; roomOwner?: string; roomState?: 'open' | 'ended' }
} {
  const mark = device?.sandbox
  if (mark === undefined) return {}
  return {
    sandbox: {
      by: mark.by,
      at: mark.at,
      ...(mark.guests === undefined ? {} : { guests: mark.guests }),
      ...(mark.hostedBy === undefined ? {} : { hostedBy: { account: mark.hostedBy.account, orderId: mark.hostedBy.orderId } }),
      // The room on it and who manages its members (v2-rooms.ts): the sandbox reads them beside its guests.
      ...(mark.roomId === undefined || mark.roomOwner === undefined ? {} : { roomId: mark.roomId, roomOwner: mark.roomOwner }),
      ...(mark.roomState === undefined ? {} : { roomState: mark.roomState })
    }
  }
}

export function meBody(
  account: V2Account,
  currentDeviceId: string,
  factors: FactorPosture = NO_FACTORS,
  names: (deviceId: string) => boolean = () => false,
  origins: ConfiguredOrigins = null
): Record<string, unknown> {
  return {
    username: account.username,
    displayName: account.displayName,
    avatar: account.avatar,
    skin: account.skin ?? null,
    claimedAt: account.claimedAt,
    devices: account.devices.map((d) => ({
      id: d.id,
      kind: d.kind,
      name: d.name,
      addedAt: d.addedAt,
      lastSeenAt: d.lastSeenAt,
      current: d.id === currentDeviceId,
      ...sandboxRow(d)
    })),
    desktops: account.desktops.map((desktop) => desktopBody(desktop, names(desktop.deviceId), origins)),
    recoveryCodesLeft: account.recovery.length,
    factors,
    // Owner-only, like everything on this body. `publicProfile` carries none.
    hasPassword: account.passwordless !== true,
    email: account.email ?? null,
    links: linkedView(account)
  }
}

/**
 * Whether a trusted name exists for a Mac, as a function of its device id.
 * A registry with no zone answers false for every one of them — which is the
 * truth, not a missing capability.
 */
/** Would these door claims move a door off another desktop of the account? Unreadable claims are putDesktop's to refuse. */
function takesHeldDoor(account: V2Account, deviceId: string, doors: unknown): boolean {
  if (!Array.isArray(doors)) return false
  return doors.some((team) => typeof team === 'string' && account.desktops.some((d) => d.deviceId !== deviceId && (d.doors ?? []).some((door) => door.team === team)))
}

const hasNames = (ctx: V2Context): ((deviceId: string) => boolean) =>
  ctx.names === undefined ? () => false : (deviceId) => ctx.names!.hasNames(deviceId)

async function mine(ctx: V2Context, rest: string[]): Promise<void> {
  const { response, v2, method } = ctx
  // A CONSOLE SESSION READS A LITTLE OF THIS FAMILY (who is signed in, the
  // machines from outside, the device pass) and nothing else of it, and never
  // on the auth host. Asked for by kind here, and held to its allow-list here
  // as well as at the door (console-scope.ts): two locks, one list.
  // A phone not kept yet may ask for its pass, and only that: the answer tells it why it waits.
  const askingPass = rest.length === 2 && rest[0] === 'device-grant' && rest[1] === 'phone'
  const signed = signedIn(ctx.request, v2, 'any', { console: ctx.via !== 'auth', pending: askingPass })
  if (signed === null) {
    refuse(response, 401, 'unauthenticated')
    return
  }
  if (signed.claims.via === 'console' && !consoleMayAsk(method === 'HEAD' ? 'GET' : method, `/${ctx.parts.join('/')}`)) {
    refuse(response, 403, 'console_scope')
    return
  }
  const { account, claims } = signed

  if (rest.length === 0 && method === 'GET') {
    v2.accounts.touch(account.username, claims.dev)
    const fresh = v2.accounts.get(account.username) ?? account
    // A hosted sandbox reads itself alone, and no factor of the account's (hosted-scope.ts).
    const factors = isHosted(signed.device) ? NO_FACTORS : v2.factors.store.summary(account.username)
    v2Json(response, 200, meBody(hostedView(fresh, signed.device), claims.dev, factors, hasNames(ctx), v2.relayPasses?.origins))
    return
  }
  /*
   * A SANDBOX ACTS ON NOTHING BUT ITSELF (v2-sandbox.ts). Refused here, before
   * any proof is asked for: deleting the account, revoking another device,
   * keeping or removing a phone, the password, rescue codes. Leaving — its
   * own row under /devices — is still its own to do.
   */
  const actsOnAccount =
    (rest.length === 0 && method === 'DELETE') ||
    (rest.length === 2 && rest[0] === 'devices' && method === 'DELETE' && (ctx.decode(rest[1]) ?? '').toLowerCase() !== claims.dev) ||
    (rest.length === 3 && rest[0] === 'phones' && method === 'POST') ||
    (rest.length === 1 && (rest[0] === 'password' || rest[0] === 'recovery-codes') && method === 'POST')
  if (actsOnAccount && refusedAsSandbox(response, signed.device)) return
  if (rest.length === 0 && method === 'DELETE') {
    await deleteAccount(ctx, signed)
    return
  }
  if (rest.length === 0 && method === 'PATCH') {
    const body = await readJsonBody(ctx.request, PROFILE_BODY)
    if (!body.ok) {
      refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
      return
    }
    const out = v2.accounts.setProfile(account.username, {
      ...(body.value.displayName === undefined ? {} : { displayName: body.value.displayName }),
      ...(body.value.avatar === undefined ? {} : { avatar: body.value.avatar }),
      ...(body.value.skin === undefined ? {} : { skin: body.value.skin })
    })
    if (!out.ok) {
      refuse(response, out.reason === 'not_found' ? 404 : 400, out.reason)
      return
    }
    v2Json(
      response,
      200,
      meBody(
        v2.accounts.get(account.username) ?? account,
        claims.dev,
        v2.factors.store.summary(account.username),
        hasNames(ctx),
        v2.relayPasses?.origins
      )
    )
    return
  }
  // The seats this person holds, anywhere — rendered by the seat routes so
  // there is one shape of a seat on the wire.
  if (rest.length === 1 && rest[0] === 'seats' && method === 'GET') {
    mySeats(ctx, signed)
    return
  }

  // ── the one queue (identity v3) ────────────────────────────────────────
  //
  // GET /v2/me/requests is the VIEW over the sign-ins waiting for a nod, read
  // live so nothing is stored twice; they are answered at /v2/me/approvals.
  // The bodies of these live in v2-requests.ts; here are the mount points,
  // kept small so V3-10's join-code routes merge beside them.
  if (rest.length === 1 && rest[0] === 'requests' && method === 'GET') {
    listRequests(ctx, signed)
    return
  }
  if (rest.length === 1 && rest[0] === 'events' && method === 'GET') {
    const since = Number(new URL(ctx.request.url ?? '', 'http://x').searchParams.get('since') ?? '0')
    listEvents(ctx, signed, since)
    return
  }
  if (rest.length === 1 && rest[0] === 'devices' && method === 'GET') {
    v2Json(response, 200, { devices: meBody(hostedView(account, signed.device), claims.dev).devices })
    return
  }
  // A host tearing a sandbox down (v2-sandbox.ts): no step-up, it only narrows the account.
  if (rest.length === 2 && rest[0] === 'sandboxes' && method === 'DELETE') {
    removeSandbox(ctx, signed, ctx.decode(rest[1]) ?? '')
    return
  }
  // S6: who the owner lets into one sandbox, and the rooms a guest is invited to (v2-guests.ts).
  if (rest.length === 3 && rest[0] === 'sandboxes' && rest[2] === 'guests' && method === 'PUT') {
    await putSandboxGuests(ctx, signed, ctx.decode(rest[1]) ?? '')
    return
  }
  if (rest.length === 1 && rest[0] === 'guest-of' && method === 'GET') {
    guestOf(ctx, signed)
    return
  }
  if (rest.length === 2 && rest[0] === 'devices' && method === 'DELETE') {
    const id = (ctx.decode(rest[1]) ?? '').toLowerCase()
    /**
     * STEP UP FIRST — taking another device off the account is on the list.
     *
     * It was a bearer-only act, which made a stolen session enough to detach
     * the owner's own machines: the thief keeps the one sitting they hold and
     * the owner is left with whatever the last-device rule spares them. The
     * desktop already asked for the password before calling this, but it asked
     * ITSELF — a check on the client is a check a caller can skip.
     */
    if (!(await readAndStepUp(ctx, signed, 'revoke-device')).ok) return
    // The name, read BEFORE the revoke removes it, so the roster event can
    // quote which device left.
    const goneName = account.devices.find((d) => d.id === id)?.name
    const out = v2.accounts.revokeDevice(account.username, id)
    if (!out.ok) {
      refuse(response, out.reason === 'last_device' ? 409 : 404, out.reason)
      return
    }
    // §06: every device is told.
    v2.events.append(account.username, { kind: 'revoked', ...(goneName === undefined ? {} : { device: goneName }) })
    // Revoking the device in your hand is allowed, and it ends this session —
    // so the browser is handed an empty cookie rather than one that no longer
    // opens anything.
    noContent(response, id === claims.dev ? { 'set-cookie': clearedCookie() } : {})
    return
  }
  /*
   * A PHONE JOINED: KEEP IT? (owner 2026-11-17). Only the Mac that showed the
   * phone's code is asked, and only it may answer: the code's minting device
   * is on the pending mark, so no other device of the account (a browser, a
   * phone, another Mac) can keep a phone or see one waiting. Keep makes it a
   * trusted phone; Remove revokes it everywhere, as Devices does. No step-up:
   * the code was minted under one, and Remove only ever takes trust away.
   */
  if (rest.length === 2 && rest[0] === 'phones' && rest[1] === 'pending' && method === 'GET') {
    ctx.response.setHeader('cache-control', 'private, no-store')
    v2Json(response, 200, v2.accounts.pendingPhones(account.username, claims.dev))
    return
  }
  if (rest.length === 3 && rest[0] === 'phones' && (rest[2] === 'keep' || rest[2] === 'remove') && method === 'POST') {
    const id = (ctx.decode(rest[1]) ?? '').toLowerCase()
    const name = account.devices.find((d) => d.id === id)?.name
    const out = rest[2] === 'keep' ? v2.accounts.keepPhone(account.username, id, claims.dev) : v2.accounts.removePendingPhone(account.username, id, claims.dev)
    if (!out.ok) {
      refuse(response, 404, out.reason)
      return
    }
    // §06: every device is told when one leaves.
    if (rest[2] === 'remove') v2.events.append(account.username, { kind: 'revoked', ...(name === undefined ? {} : { device: name }) })
    v2Json(response, 200, { ok: true })
    return
  }
  // Would this act pass on the last five minutes alone? Asked by /me before it
  // shows a password field, so nobody types one a trip would throw away.
  if (rest.length === 2 && rest[0] === 'step-up' && method === 'GET') return answerFresh(ctx, signed, ctx.decode(rest[1]) ?? '')
  if (rest.length === 1 && rest[0] === 'password' && method === 'POST') {
    if (!mayGuessPassword(ctx, signed)) return
    const body = await readJsonBody(ctx.request, SMALL_BODY)
    if (!body.ok) {
      refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
      return
    }
    if (account.passwordless === true) {
      await setFirstPassword(ctx, signed, body.value)
      return
    }
    // The caller's own sitting is kept; every other one ends with the change.
    const out = await v2.accounts.changePassword(
      account.username,
      body.value.current,
      body.value.next,
      claims.jti
    )
    if (!out.ok) {
      refuse(response, out.reason === 'bad_credentials' ? 401 : 400, out.reason)
      return
    }
    // The change is what "not me" was waiting for: the old password is gone,
    // so the lock it put on signing in comes off.
    v2.factors.store.setMustChangePassword(account.username, false)
    noContent(response)
    return
  }
  // ONE VERIFICATION, EVERY MACHINE, TWELVE HOURS (v2-device-grant.ts).
  if (rest.length === 2 && rest[0] === 'device-grant' && rest[1] === 'options' && method === 'POST') {
    grantOptions(ctx, signed)
    return
  }
  if (rest.length === 2 && rest[0] === 'device-grant' && rest[1] === 'machine' && method === 'POST') {
    await issueMachineGrant(ctx, signed)
    return
  }
  if (rest.length === 2 && rest[0] === 'device-grant' && rest[1] === 'phone' && method === 'POST') {
    issuePhoneGrant(ctx, signed)
    return
  }
  if (rest.length === 2 && rest[0] === 'device-grant' && rest[1] === 'watch' && method === 'POST') {
    issueWatchGrant(ctx, signed)
    return
  }
  if (rest.length === 1 && rest[0] === 'device-grant' && method === 'POST') {
    await issueGrant(ctx, signed)
    return
  }
  if (rest.length === 1 && rest[0] === 'recovery-codes' && method === 'POST') {
    if (!(await heldWhenFresh(ctx, signed, 'add-factor'))) return
    const codes = v2.accounts.mintRecoveryCodes(account.username, claims.jti)
    // Shown ONCE. They are stored hashed, so this is the only moment they
    // exist in readable form anywhere.
    v2Json(response, 201, { codes })
    return
  }
  if (rest.length === 1 && rest[0] === 'desktops' && method === 'GET') {
    // ONLY THIS ACCOUNT'S. Any device of it may read them — that is the whole
    // point of the picker — but the answer is built from the signed-in
    // account and never from anything the caller named.
    // Each row is also a FleetMachine (src/shared/fleet.ts) — online
    // from the relay, the base the shell reaches it under, and its profile.
    // Additive: every member a client read before is still there.
    const presence = ctx.presence?.(account.username) ?? new Map()
    const now = Date.now()
    // THE CONSOLE'S PAGE READS THEM FROM OUTSIDE: the name, the platform it
    // reported, whether it holds its line. Nothing from inside a machine before
    // its gate (owner: workspace names too), and that rule is kept here rather
    // than left to the page, so what the page is never sent it cannot show.
    const outside = signed.claims.via === 'console'
    // A hosted sandbox is shown its own desktop and nothing else of the account's (hosted-scope.ts).
    const seen = hostedView(account, signed.device)
    v2Json(
      response,
      200,
      seen.desktops.map((desktop) => ({
        ...(outside ? {} : desktopBody(desktop, hasNames(ctx)(desktop.deviceId), ctx.v2.relayPasses?.origins)),
        ...fleetRow(desktop, presence.get(desktop.deviceId), now, seen.sessions),
        // The relay node lines it holds are the operator's addresses, nothing
        // from inside the machine, so the console's outside view carries them
        // too: it is what sends a phone's sealed traffic through the node.
        nodes: configuredNodes(desktop.nodes, ctx.v2.relayPasses?.origins),
        // The owner's own fact about the machine, not one from inside it: the console sees it too.
        ...sandboxRow(account.devices.find((d) => d.id === desktop.deviceId))
      }))
    )
    return
  }
  // REACH v2.1 — the Mac's own certificate. Before /open, because both are
  // three parts under desktops and this one owns its whole verb set.
  if (rest.length === 3 && rest[0] === 'desktops' && rest[2] === 'cert') {
    handleCertRoute(ctx, signed, (ctx.decode(rest[1]) ?? '').toLowerCase())
    return
  }
  /*
   * THERE IS NO `POST …/desktops/:id/open` ANY MORE (reach v2.1).
   *
   * It minted a canvas token for the `?open=&key=&device=` admission, and that
   * whole ceremony is retired: the relay prefix is already gated by the
   * account session, and what admits a phone AT THE MAC is the pairing token
   * the Mac prints, held by the companion. A second credential minted here
   * would be a second thing to get wrong about a door that is already shut.
   */
  if (rest.length === 2 && rest[0] === 'desktops' && method === 'PUT') {
    const deviceId = (ctx.decode(rest[1]) ?? '').toLowerCase()
    // Only that desktop may describe itself: another device of the same
    // account could otherwise rewrite the workspace list of a machine it has
    // never seen.
    if (deviceId !== claims.dev) {
      refuse(response, 403, 'not_this_device')
      return
    }
    // And only a desktop: a phone, a browser or a watch filing itself would be listed as a Mac and
    // let into a desktop's routes (security review 2026-11-17, M1).
    if (signed.device.kind !== 'desktop') {
      refuse(response, 403, 'desktop_only')
      return
    }
    const body = await readJsonBody(ctx.request, SMALL_BODY)
    if (!body.ok) {
      refuse(response, body.reason === 'too_large' ? 413 : 400, 'malformed')
      return
    }
    // A sandbox serves a door nobody holds, and takes none from a machine of the account (v2-sandbox.ts).
    if (takesHeldDoor(account, deviceId, body.value.doors) && refusedAsSandbox(response, signed.device)) return
    // A card is REFUSED, not ignored: a desktop that signed the wrong bytes
    // would otherwise keep publishing workspaces and quietly stay unreachable.
    // THE COMPUTER IS STILL FILED, without the card (12-25): refused whole, a new
    // computer was on the account and in nobody's list, so no other computer of it
    // was ever read or let in. Over the relay it needs no card. A card it filed
    // before stays, as with any PUT that brings none.
    let reach: ReturnType<typeof readReach> | undefined
    if (body.value.reach !== undefined) {
      reach = readReach(deviceId, signed.device.jwk, { reach: body.value.reach, sig: body.value.sig })
      if (reach === null) {
        const filed = v2.accounts.putDesktop(account.username, deviceId, {
          name: body.value.name,
          workspaces: body.value.workspaces,
          profile: body.value.profile,
          appVersion: body.value.appVersion
        })
        v2.oauth.log(`desktop ${deviceId.slice(0, 8)}: reach card refused, ${reachRefusal({ reach: body.value.reach, sig: body.value.sig })}; ${filed.ok ? 'filed without it' : filed.reason}`)
        refuse(response, 400, 'bad_reach')
        return
      }
    }
    // A card filed without node lines comes from a build that holds none (an
    // older one, 2026-11-29: Solis back on 0.6.72 still showed hkg-1): that
    // clears them. A PUT with no card (a workspace list, a door claim) says
    // nothing of them, and what is filed stays.
    const nodes = readReachNodes(body.value.nodes, v2.relayPasses?.origins) ?? (reach === undefined ? undefined : [])
    const out = v2.accounts.putDesktop(account.username, deviceId, {
      name: body.value.name,
      workspaces: body.value.workspaces,
      profile: body.value.profile,
      appVersion: body.value.appVersion,
      ...(body.value.doors === undefined ? {} : { doors: body.value.doors }),
      ...(reach === undefined ? {} : { reach }),
      // Beside the card, never signed by it, and only what this registry vouches for (v2-reach-nodes.ts).
      ...(nodes === undefined ? {} : { nodes })
    })
    if (!out.ok) {
      v2.oauth.log(`desktop ${deviceId.slice(0, 8)}: record refused, ${out.reason}`)
      refuse(response, out.reason === 'not_found' ? 404 : 400, out.reason)
      return
    }
    /**
     * A DOOR THAT CHANGED HANDS IS TOLD TO EVERY DEVICE (V3-18 · A4).
     *
     * The Mac that lost it learns from this feed that it stopped serving — it
     * may have been asleep when the relay superseded its line, and "my team is
     * offline and I do not know why" is the failure this whole lane exists to
     * end. The device named is the one that TOOK it, because that is the
     * sentence: "alpha moved to Mac Studio".
     */
    for (const _gone of out.moved) {
      v2.events.append(account.username, { kind: 'door-moved', device: signed.device.name })
    }
    // A sandbox's workspaces are what was shared into it: its room is named for them, and made at the first (v2-rooms.ts).
    if (isSandbox(signed.device)) v2.rooms.desktopFiled(account.username, deviceId)
    noContent(response)
    return
  }
  refuse(response, 404, 'not_found')
}
