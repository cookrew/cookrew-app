import type { ServerResponse } from 'node:http'
import { callerAddress } from './v2-limiter'
import { v2Error, type V2Error } from './v2-copy'
import { factorError, type FactorError } from './v2-factor-copy'
import { SESSION_COOKIE, type V2Context } from './v2-routes'
import type { Pending } from './v2-pending'
import { SESSION_TTL_MS } from './v2-tokens'
import { tokenExpiry, type VerifiedBy } from './v2-session-age'
import { authorizeSession, signInProvesPass, stillOpen, type FirstFactor } from './auth-finish'
import { heldForOpener } from './auth-step-up'

/**
 * IDENTITY v2, PHASE 4 — THE SHAPE OF AN ANSWER.
 *
 * The same three rules the rest of /v2 holds to, in the one place phase 4's
 * routes can share them: private and never stored, a refusal that carries a
 * sentence, and a session handed over as a cookie the page cannot read.
 *
 * They are written here rather than imported from v2-routes.ts because that
 * file is being edited by two other phases this week; a helper each phase can
 * see is a helper nobody has to merge.
 */

const PRIVATE: Record<string, string> = { 'cache-control': 'private, no-store', vary: 'cookie, authorization' }

export function json(
  response: ServerResponse,
  code: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.byteLength),
    ...PRIVATE,
    ...headers
  })
  response.end(payload)
}

export function noContent(response: ServerResponse, headers: Record<string, string> = {}): void {
  response.writeHead(204, { ...PRIVATE, ...headers })
  response.end()
}

/** A refusal in the shared vocabulary — the one v2-copy.ts already owns. */
export const refuse = (
  response: ServerResponse,
  code: number,
  error: V2Error,
  headers: Record<string, string> = {}
): void => json(response, code, v2Error(error), headers)

/** A refusal in phase 4's own vocabulary. */
export const refuseFactor = (
  response: ServerResponse,
  code: number,
  error: FactorError,
  headers: Record<string, string> = {}
): void => json(response, code, factorError(error), headers)

/** Secure, Path=/, no Domain — the three the `__Host-` prefix requires. */
export const sessionCookie = (token: string): string =>
  `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; HttpOnly; SameSite=Lax; Secure`

/** The address a limiter counts by; never an identity (see v2-limiter.ts). */
export const asking = (ctx: V2Context): string =>
  callerAddress(ctx.request.headers, ctx.request.socket.remoteAddress, ctx.v2.trustedProxies)

/**
 * WHO THE BROWSER THINKS IT IS TALKING TO, which is what WebAuthn compares
 * against. The configured origin when there is one — the deployment knows its
 * own name better than a header does — and otherwise the Host this request
 * arrived on, which is what a browser used and therefore what it signed over.
 */
export function relyingParty(ctx: V2Context): { origin: string; rpId: string } {
  const product = ctx.v2.origin === null || ctx.v2.origin === '' ? null : ctx.v2.origin
  // ON THE AUTH ORIGIN the browser signs over that origin, and the passkeys it
  // offers are the product's: their rpId is the product's host, a registrable
  // suffix of the auth host, so one passkey opens both.
  const auth = ctx.auth !== undefined || ctx.via === 'auth' ? ctx.v2.auth : null
  if (auth !== null && product !== null) return { origin: auth.origin, rpId: new URL(product).hostname }
  // ON THE API HOST no page lives, and the one page that may call it is the
  // console: a passkey checked here was touched there or nowhere. Never the
  // product origin, which is a static site that asks for no passkey; with no
  // console configured the origin is one no browser can sign over.
  if (ctx.via === 'api' && product !== null) {
    return { origin: ctx.v2.consoleOrigin ?? NO_PAGE_ORIGIN, rpId: new URL(product).hostname }
  }
  // An empty configured origin is NOT a configuration: it would make
  // `new URL('')` throw and quietly hand the rpId back to the Host header.
  const host = ctx.request.headers.host ?? 'localhost'
  const origin = product ?? `${ctx.secure ? 'https' : 'http'}://${host}`
  try {
    return { origin, rpId: new URL(origin).hostname }
  } catch {
    return { origin, rpId: host.split(':')[0] }
  }
}

/** An origin no page can have (RFC 6761), for a host that takes a passkey from no page at all. */
const NO_PAGE_ORIGIN = 'https://no-page.invalid'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * THE DEVICE A SIGN-IN MAY ATTACH. Whatever a body sent, on the auth origin it
 * is the device the request bound before anybody authenticated: a page there
 * never names one, and a body that tried is not believed.
 */
export const deviceFor = (ctx: V2Context, sent: unknown): unknown =>
  ctx.auth === undefined ? sent : ctx.auth.request.device

/**
 * ENOUGH OF A DEVICE TO DECIDE THE LADDER BY.
 *
 * The account store is the authority on what a device is and refuses the rest
 * at attach time; this reads only what the ladder needs BEFORE anything is
 * attached — is this device already on the account, and what should the
 * approval prompt call it.
 */
export function deviceShape(input: unknown): { id: string; kind: string; name: string } | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const raw = input as { id?: unknown; kind?: unknown; name?: unknown }
  const id = typeof raw.id === 'string' ? raw.id.toLowerCase() : ''
  if (!UUID.test(id)) return null
  if (raw.kind !== 'desktop' && raw.kind !== 'phone' && raw.kind !== 'browser') return null
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name.length === 0 || name.length > 64) return null
  return { id, kind: raw.kind, name }
}

/**
 * THE END OF EVERY RUNG — and the only place phase 4 attaches a device.
 *
 * Whatever proved it (a passkey, six digits, a nod from the Mac, a rescue
 * code), the finish is identical: the device joins the account, a sitting is
 * opened for it, and the browser is handed an HttpOnly cookie while the app
 * is handed the same token in the body.
 */
/**
 * A RUNG WAS CLIMBED. What that is worth depends on what the pending is for.
 *
 * A sign-in ends in a session. A STEP-UP ends in permission: the caller is
 * already signed in, so minting them a second session would be a strange prize
 * for proving who they are, and attaching a device as a side effect of
 * changing a password would be worse. So the act-pending is marked and
 * answered 204, and the caller repeats the request it was refused.
 *
 * One function because the four rungs must not each decide this. They used to
 * call completeSignIn directly, and a fifth rung added later would have
 * inherited the sign-in ending by default — which is the wrong default for
 * everything on the step-up list.
 */
export function finishRung(ctx: V2Context, pending: Pending, id: string, by: VerifiedBy | null): void {
  // A step-up climbed on auth.cookrew.dev counts only when the browser that
  // asked spends the code with its own session (auth-step-up.ts).
  if (pending.act !== undefined && pending.authRequest !== undefined && ctx.auth !== undefined) {
    heldForOpener(ctx, pending, id, by)
    return
  }
  if (pending.act !== undefined) {
    ctx.v2.factors.pending.authorise(id)
    // The sitting that asked has just proved itself: its five minutes start now.
    if (pending.opener !== undefined && by !== null) ctx.v2.accounts.markVerified(pending.username, pending.opener.jti, by)
    noContent(ctx.response)
    return
  }
  // A sign-in pending was opened by its first step: the password, or a provider's trip (`via`).
  if (completeSignIn(ctx, pending.username, pending.device, by, true, pending.via === undefined ? 'password' : 'provider')) ctx.v2.factors.pending.close(id)
}

/**
 * `by` is what proved the sign-in's second step (or the passkey that was all of
 * it): the sitting starts verified, so its first five minutes reach the
 * sensitive acts without asking again (v2-session-age.ts).
 */
/**
 * `trust: false`: the second step was set up in this same sign-in, so it proves
 * no more than the first factor did, and the machine is not trusted by it. The
 * account password as that first factor is itself the proof (auth-finish.ts ·
 * signInProvesPass): the computer is trusted from this sign-in, not asked again.
 * `firstFactor`: what the sign-in's first step was (auth-finish.ts · signInProvesPass).
 */
export function completeSignIn(
  ctx: V2Context,
  username: string,
  device: unknown,
  by: VerifiedBy | null,
  trust: boolean = true,
  firstFactor: FirstFactor = null
): boolean {
  const { v2, response } = ctx
  // Cancelled while this rung was being climbed: nothing attaches.
  if (ctx.auth !== undefined && !stillOpen(ctx, ctx.auth.request)) return false
  // On the auth origin the only device is the one the request bound.
  const attached = v2.accounts.attachDevice(username, deviceFor(ctx, device))
  if (!attached.ok) {
    refuse(response, attached.reason === 'bad_device' ? 400 : 401, attached.reason)
    return false
  }
  // The auth origin: the same attach, then a code for the client instead of a cookie.
  if (ctx.auth !== undefined) {
    return authorizeSession(ctx, ctx.auth.request, username, attached.device.id, attached.account.passwordless !== true, {
      ...(by === null ? {} : { verifiedBy: by }),
      ...(trust ? {} : { trust: false as const }),
      firstFactor
    })
  }
  const session = v2.accounts.startSession(username, attached.device.id, { ...(by === null ? {} : { verifiedBy: by }), ...(trust ? {} : { trust: false as const }) })
  if (session === null) {
    refuse(response, 500, 'malformed')
    return false
  }
  if (signInProvesPass({ by: by ?? undefined, firstFactor, trust })) v2.accounts.trustMachine(username, attached.device.id)
  const minted = v2.tokens.mintSession(username, attached.device.id, session.jti, tokenExpiry(session, ctx.v2.now(), SESSION_TTL_MS))
  json(
    response,
    201,
    // The username because a provider sign-in never typed one: this answer is
    // the first the app hears of which account it is on.
    {
      token: minted.token,
      exp: minted.exp,
      deviceId: attached.device.id,
      username,
      hasPassword: attached.account.passwordless !== true
    },
    { 'set-cookie': sessionCookie(minted.token) }
  )
  return true
}

/**
 * The challenge inside a clientDataJSON, spent.
 *
 * Read first, then SPENT, then handed to the verifier as what to expect — so
 * a replayed assertion fails on the second presentation whatever else about
 * it is perfect. The ANTI-REPLAY IS `take`, not the equality check downstream:
 * by the time the verifier compares, it is comparing the challenge we just
 * proved we issued against itself.
 */
export function spendChallenge(
  challenges: { take: (key: string, challenge: unknown) => boolean },
  key: string,
  clientDataJSON: unknown
): string | null {
  if (typeof clientDataJSON !== 'string' || clientDataJSON.length > 8192) return null
  if (!/^[A-Za-z0-9_-]+$/.test(clientDataJSON)) return null
  let challenge: unknown
  try {
    challenge = (JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown })
      .challenge
  } catch {
    return null
  }
  if (typeof challenge !== 'string' || challenge === '') return null
  return challenges.take(key, challenge) ? challenge : null
}
