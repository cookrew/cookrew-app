import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import type { AuthOpener, AuthRequest } from './auth-requests'
import { finishRequest } from './auth-finish'
import { passkeyOptionsFor, tryGrantPasskey, tryGrantPassword } from './v2-device-grant'
import { isSandbox } from './v2-accounts'
import { signedIn, v2Json, type Signed, type V2Context } from './v2-http'

/**
 * THE DEVICE PASS ON THE AUTH HOST, FOR THE CONSOLE — the password typed here,
 * never there (owner 2026-11-10), or a passkey touched here (owner 2026-12-04:
 * one sign-in, and whenever it is needed again it is made at auth.cookrew.dev,
 * so the console no longer asks for any proof on its own page).
 *
 * The console is the page that draws what machines send and keeps its tokens
 * where a script could read them. A passkey is safe to touch on such a page: a
 * touch signs one challenge and nothing reusable leaves. A password is not: a
 * script that saw it once has it for good. So the console never takes one
 * (v2-device-grant.ts refuses it unread), and sends the person here instead:
 *
 *   1. The console's page opens a `grant` request with its own session, device
 *      key, challenge and state (POST /v2/auth/requests on the API host).
 *   2. The person types the account password on THIS origin
 *      (POST /auth/api/grant), under the same three-tries rule as a pass asked
 *      for anywhere else.
 *   3. The page goes back to the console with a one-use code, and the console
 *      spends it (POST /v2/auth/token) with its verifier AND the sign-in that
 *      opened the request. Only then is a pass minted, bound to the console's
 *      own device key, exactly as a passkey's is.
 *
 * Nothing typed here counts until that last step, in the browser that asked.
 * A stranger holding the request's link can type a password and gets a code
 * only the console that asked can spend.
 */

const SAID = {
  notThisRequest: 'This page was not opened to open your machines. Start again from the console.',
  over: 'This already finished. Start again from the console.',
  sessionOver: 'The console session that asked for this has ended. Sign in to the console again, then try once more.',
  locked: 'This account is locked down after “Not me”. Change the password at auth.cookrew.dev first.',
  noPassword: 'This account has no password. Use your passkey.',
  noWay: 'This account has no password and no passkey yet. Add one in Account & security, then come back.',
  noPasskey: 'This account has no passkey. Type the account password.',
  wrong: 'That is not the account password.',
  wrongPasskey: 'That passkey did not answer for this account.',
  resting: 'Too many wrong tries. Try again in a minute.',
  empty: 'Use your passkey, or type your account password.',
  badDevice: 'This device’s key cannot be named. Sign in to the console again.',
  sandbox: 'This is a sandbox. Your machines can enter it, but it never enters them.'
} as const

const said = (ctx: V2Context, status: number, error: string, message: string, extra: Record<string, unknown> = {}): void =>
  v2Json(ctx.response, status, { error, message, ...extra })

/** The sign-in a session continues: carried across renewals, so a token renewed mid-trip is still the one that asked. */
const sittingOf = (ctx: V2Context, signed: Signed): string =>
  ctx.v2.accounts.session(signed.account.username, signed.claims.jti)?.sitting ?? signed.claims.jti

/** Is the sign-in that opened this request still live, on the device that opened it? */
function openerLive(ctx: V2Context, opener: AuthOpener): boolean {
  const live = ctx.v2.accounts.liveSessionOf(opener.username, opener.device)
  return live !== null && (live.sitting ?? live.jti) === opener.jti
}

/**
 * WHO MAY OPEN A GRANT REQUEST: a console session, for its own device, on an
 * account that has a password to type. The opener records the SIGN-IN (its
 * sitting), not the token: a console token is renewed every few minutes.
 * Answers null with the refusal written.
 */
export function openerForGrant(ctx: V2Context, signed: Signed | null, deviceId: string): AuthOpener | null {
  if (signed === null) {
    said(ctx, 401, 'unauthenticated', SAID.sessionOver)
    return null
  }
  if (signed.claims.via !== 'console') {
    said(ctx, 400, 'bad_flow', SAID.notThisRequest)
    return null
  }
  if (deviceId !== signed.claims.dev) {
    said(ctx, 403, 'not_this_device', SAID.badDevice)
    return null
  }
  if (ctx.v2.factors.store.mustChangePassword(signed.account.username)) {
    said(ctx, 403, 'locked', SAID.locked)
    return null
  }
  // A pass takes the password or a passkey: an account with neither has nothing to prove it with here.
  if (signed.account.passwordless === true && !ctx.v2.factors.store.hasPasskey(signed.account.username)) {
    said(ctx, 409, 'password_required', SAID.noWay)
    return null
  }
  return { username: signed.account.username, jti: sittingOf(ctx, signed), device: signed.claims.dev }
}

/** The ways this request's account proves itself on this page, for its summary; null for any other request. */
export function grantWaysOf(ctx: Pick<V2Context, 'v2'>, request: AuthRequest): { readonly passkey: boolean; readonly password: boolean } | null {
  const opener = request.opener
  if (request.intent !== 'grant' || opener === null) return null
  const account = ctx.v2.accounts.get(opener.username)
  if (account === null) return null
  return { passkey: ctx.v2.factors.store.hasPasskey(opener.username), password: account.passwordless !== true }
}

/** A passkey challenge belongs to the request it was issued for: another page cannot spend it. */
const pageChallengeKey = (request: AuthRequest): string => `grant-page|${request.id}`

/** The gates every page call on a `grant` request passes. Answers the opener, or null with the refusal written. */
function liveOpener(ctx: V2Context, request: AuthRequest): AuthOpener | null {
  const opener = request.opener
  if (request.intent !== 'grant' || opener === null) {
    said(ctx, 404, 'not_this_request', SAID.notThisRequest)
    return null
  }
  if (ctx.v2.auth?.requests.isOpen(request) !== true) {
    said(ctx, 410, 'expired', SAID.over)
    return null
  }
  if (ctx.v2.accounts.get(opener.username) === null || !openerLive(ctx, opener)) {
    said(ctx, 401, 'session_over', SAID.sessionOver)
    return null
  }
  if (ctx.v2.factors.store.mustChangePassword(opener.username)) {
    said(ctx, 403, 'locked', SAID.locked)
    return null
  }
  return opener
}

/** POST /auth/api/grant/options — the passkey challenge for this request, on the auth origin. */
export function grantOptionsOnPage(ctx: V2Context, request: AuthRequest): void {
  const opener = liveOpener(ctx, request)
  if (opener === null) return
  if (!ctx.v2.factors.options.take(`grant-page|${request.id}`)) return said(ctx, 429, 'rate_limited', SAID.resting)
  const passkey = passkeyOptionsFor(ctx, opener.username, pageChallengeKey(request))
  if (passkey === null) return said(ctx, 409, 'no_passkey', SAID.noPasskey)
  v2Json(ctx.response, 200, { passkey })
}

/**
 * POST /auth/api/grant {password} | {credential} — on the auth origin, for the
 * bound request. A proof made NOW, as every pass takes (v2-device-grant.ts ·
 * provenNow): the password typed here, or a passkey answered here by a verified
 * person for this request's own challenge. Both count against the same tries.
 */
export async function grantOnPage(ctx: V2Context, request: AuthRequest, body: Record<string, unknown>): Promise<void> {
  const { v2 } = ctx
  const opener = liveOpener(ctx, request)
  if (opener === null) return
  const account = v2.accounts.get(opener.username)
  if (account === null) return said(ctx, 401, 'session_over', SAID.sessionOver)
  let by: 'passkey' | 'password'
  if (body.credential !== undefined) {
    const tried = tryGrantPasskey(ctx, opener.username, opener.device, pageChallengeKey(request), body.credential)
    if (!tried.ok) {
      if (tried.resting) return said(ctx, 429, 'resting', SAID.resting, { retryAfterMs: tried.retryAfterMs })
      return said(ctx, 401, 'wrong', SAID.wrongPasskey, { triesLeft: tried.triesLeft })
    }
    by = 'passkey'
  } else {
    if (account.passwordless === true) return said(ctx, 409, 'password_required', SAID.noPassword)
    if (typeof body.password !== 'string' || body.password === '') return said(ctx, 400, 'proof_required', SAID.empty)
    const tried = await tryGrantPassword(ctx, opener.username, opener.device, body.password)
    if (!tried.ok) {
      if (tried.resting) return said(ctx, 429, 'resting', SAID.resting, { retryAfterMs: tried.retryAfterMs })
      return said(ctx, 401, 'wrong', SAID.wrong, { triesLeft: tried.triesLeft })
    }
    by = 'password'
  }
  v2.auth?.log(`device pass: ${by} on the auth origin`)
  // What is held for the console is that a proof was made, and nothing else:
  // the pass itself is minted when the console that asked spends the code.
  finishRequest(ctx, request, { status: 201, body: { status: 'grant' } })
}

/**
 * THE PASS IS MINTED HERE AND ONLY HERE: for the console that opened the
 * request, holding its verifier (checked by the redeem) and the very sign-in
 * that asked. A browser that got hold of the request's link can finish the
 * page and is handed nothing.
 */
export function spendGrant(ctx: V2Context, request: AuthRequest): void {
  const { v2, response } = ctx
  const signed = signedIn(ctx.request, v2, 'bearer', { console: true })
  const opener = request.opener
  if (
    signed === null ||
    opener === null ||
    signed.claims.via !== 'console' ||
    signed.account.username !== opener.username ||
    signed.claims.dev !== opener.device ||
    sittingOf(ctx, signed) !== opener.jti
  ) {
    return said(ctx, 401, 'unauthenticated', SAID.sessionOver)
  }
  if (v2.factors.store.mustChangePassword(signed.account.username)) return said(ctx, 403, 'locked', SAID.locked)
  // A pass for every machine, so never for a sandbox (v2-sandbox.ts), as in v2-device-grant.ts.
  if (isSandbox(signed.device)) return said(ctx, 403, 'sandbox_device', SAID.sandbox)
  const jkt = jwkThumbprint(signed.device.jwk)
  if (jkt === null) return said(ctx, 400, 'bad_device', SAID.badDevice)
  // The session is NOT marked freshly verified, unlike a pass asked for
  // directly (v2-device-grant.ts): a console session can do no sensitive act,
  // so there is no five-minute window worth opening for it.
  const minted = v2.tokens.mintGrant(signed.account.username, signed.device.id, jkt, opener.jti)
  response.setHeader('cache-control', 'private, no-store')
  v2Json(response, 201, { grant: minted.token, exp: minted.exp, deviceId: signed.device.id })
}
