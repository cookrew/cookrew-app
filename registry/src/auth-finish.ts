import { OAUTH_LOOPBACK_PATH, OAUTH_SCHEME_HOST } from '../../src/shared/oauth'
import { AUTH_CODE_TTL_MS, AUTH_REQUEST_TTL_MS, type AuthHandoff } from '../../src/shared/auth-site'
import type { AuthRequest, AuthResult } from './auth-requests'
import type { ProviderProof } from './v2-oauth-providers'
import { refuse, v2Json, type V2Context, type V2Identity } from './v2-http'
import { SESSION_TTL_MS } from './v2-tokens'
import { tokenExpiry, type VerifiedBy } from './v2-session-age'
import { isSandbox } from './v2-accounts'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'

/**
 * IS THIS REQUEST STILL WAITING? Asked at the last moment before anything is
 * minted: a cancel can land while a password is being checked, and a
 * sign-in that finishes after it must not hand anybody a session.
 */
export function stillOpen(ctx: V2Context, request: AuthRequest): boolean {
  if (ctx.v2.auth?.requests.isOpen(request) === true) return true
  const denied = request.stage === 'denied'
  v2Json(ctx.response, 410, {
    error: denied ? 'denied' : 'expired',
    message: denied ? 'This sign-in was cancelled. Start again from the app that asked.' : 'This sign-in is over. Start again.'
  })
  return false
}

/**
 * THE END OF A SIGN-IN ON THE AUTH ORIGIN.
 *
 * Everything before this line is the ladder every client already climbs; this
 * is the one place where the auth origin differs from the product origin. A
 * sign-in that finishes here mints its session exactly as anywhere else, and
 * then hands the page a way back instead of the session: the token is held
 * for the client that opened the request and reaches it only through a
 * one-use code spent with that client's verifier. No cookie is set here.
 */

/** Where the product origin lives, which is where every client is returned to. */
export function productOrigin(v2: V2Identity): string {
  if (v2.origin === null || v2.origin === '') throw new Error('The auth origin needs a configured product origin')
  return v2.origin.replace(/\/+$/, '')
}

/**
 * Where the WEB client lives: the page whose session is a cookie. On a
 * registry that splits its hosts (0.6.0) that is the account page on the auth
 * origin, the one host with a cookie; on one host, the product origin.
 */
export function webOrigin(v2: V2Identity): string {
  return v2.apiOrigin !== null && v2.auth !== null ? v2.auth.origin : productOrigin(v2)
}

/** The way back for this request, carrying the code or the error and nothing else. */
export function handoffFor(v2: V2Identity, request: AuthRequest, outcome: { code: string } | { error: 'denied' | 'expired' }): AuthHandoff {
  if (request.client === 'cli') return { kind: 'cli' }
  // The phone app collects it with its verifier (OpenInput.collect): the browser is only told to go back.
  if (request.collect) return { kind: 'collect' }
  if (request.client === 'web') {
    const params = new URLSearchParams({ ...outcome, state: request.clientState ?? '' })
    return { kind: 'web', url: `${webOrigin(v2)}/auth/complete?${params.toString()}` }
  }
  // THE CONSOLE'S WAY BACK is its own fixed address, built from the configured
  // origin and never from anything the request said. The page there spends the
  // code with the verifier only it holds (POST /v2/auth/token).
  if (request.client === 'console') {
    const params = new URLSearchParams({ ...outcome, state: request.clientState ?? '' })
    return { kind: 'web', url: `${v2.consoleOrigin ?? productOrigin(v2)}/auth/complete?${params.toString()}` }
  }
  const params = new URLSearchParams({ ...outcome, state: request.clientState ?? '' }).toString()
  const scheme = `cookrew://${OAUTH_SCHEME_HOST}#${params}`
  const port = request.back?.port
  const loopback = port === undefined ? null : `http://127.0.0.1:${port}${OAUTH_LOOPBACK_PATH}?${params}`
  const first = request.back?.scheme === false && loopback !== null ? loopback : scheme
  return { kind: 'app', url: first, fallback: first === scheme ? loopback : null }
}

/** Hold the result for the client and tell the page where to go. */
export function finishRequest(
  ctx: V2Context,
  request: AuthRequest,
  result: AuthResult,
  extra: Record<string, unknown> = {},
  linkProof: ProviderProof | null = null
): void {
  if (!stillOpen(ctx, request)) return
  // A page showing recovery codes keeps the person for as long as saving them
  // takes; the code waiting behind that screen lives as long as a request.
  const ttl = extra.codes === undefined ? AUTH_CODE_TTL_MS : AUTH_REQUEST_TTL_MS
  const code = ctx.v2.auth?.requests.complete(request, result, ttl, linkProof) ?? null
  ctx.v2.auth?.log(`auth request finished: client=${request.client} intent=${request.intent} status=${result.status}`)
  const handoff = code === null ? handoffFor(ctx.v2, request, { error: 'expired' }) : handoffFor(ctx.v2, request, { code })
  v2Json(ctx.response, 200, { status: 'authorized', handoff: request.client === 'cli' ? { kind: 'cli' } : handoff, ...extra })
}

/** What a sign-in's first step was: the account password, a provider's round trip, or none (a passkey alone). */
export type FirstFactor = 'password' | 'provider' | null

/**
 * DID THIS SIGN-IN MAKE THE PROOF A DEVICE PASS TAKES (owner 2026-12-04: signing
 * in is the proof). A pass for every machine takes a passkey touched by a
 * verified person, or the account password typed, at that moment, and nothing
 * else (v2-device-grant.ts · provenNow; auth-grant.ts for the console). The same
 * two, made in the sign-in, count:
 *
 *   - the account password was its first step. The ladder then made it climb
 *     its second step as well, so this is more than the gate's password alone;
 *   - a passkey ANSWERED in it (the whole sign-in, or its second step). A
 *     passkey set up in this same sign-in (`trust: false`) answered nothing yet.
 *
 * A COMPUTER'S SIGN-IN READS IT TOO: the password typed is what its machine pass
 * would ask for next (v2-device-grant.ts · issueMachineGrant), so a desktop that
 * made the proof is a trusted machine from its first sign-in, a second step set
 * up or put off in it or not.
 *
 * Not a provider's round trip, whatever followed it (security review
 * 2026-11-10: a provider is not the password), and not a recovery code on its
 * own, the rescue.
 */
export function signInProvesPass(input: { readonly by: VerifiedBy | undefined; readonly firstFactor: FirstFactor; readonly trust: boolean }): boolean {
  if (input.firstFactor === 'password') return true
  return input.by === 'passkey' && input.trust
}

/**
 * THE CONSOLE'S PASS, MINTED WITH ITS SIGN-IN. The same pass the console asks
 * for afterwards (v2-device-grant.ts · issueGrant, auth-grant.ts · spendGrant):
 * twelve hours, for the key the console proved it holds when it opened this
 * request (auth-requests.ts), under the sitting just started, so signing out
 * ends it. Null for anything else: another client, an account locked down
 * after "Not me" (a passkey still signs it in, and the gate gives it no pass
 * either), a sandbox, a key that cannot be named.
 */
function consolePass(ctx: V2Context, request: AuthRequest, username: string, deviceId: string, sitting: string): { grant: string; exp: number; deviceId: string } | null {
  if (request.client !== 'console') return null
  if (ctx.v2.factors.store.mustChangePassword(username)) return null
  const device = ctx.v2.accounts.get(username)?.devices.find((d) => d.id === deviceId) ?? null
  if (device === null || isSandbox(device)) return null
  const jkt = jwkThumbprint(device.jwk)
  if (jkt === null) return null
  const minted = ctx.v2.tokens.mintGrant(username, deviceId, jkt, sitting)
  ctx.v2.auth?.log('device pass: with the console sign-in')
  return { grant: minted.token, exp: minted.exp, deviceId }
}

/**
 * A SESSION FOR THE REQUEST'S DEVICE, minted and held. `codes` is set when the
 * account was made on this page: its recovery codes are shown once, here,
 * because this is the only screen the person who made it is looking at.
 * `firstFactor` says what the sign-in's first step was: with `verifiedBy` it
 * decides whether a console is handed its device pass with the session.
 */
export function authorizeSession(
  ctx: V2Context,
  request: AuthRequest,
  username: string,
  deviceId: string,
  hasPassword: boolean,
  options: { codes?: boolean; verifiedBy?: VerifiedBy; trust?: false; firstFactor?: FirstFactor } = {}
): boolean {
  const { v2, response } = ctx
  if (!stillOpen(ctx, request)) return false
  // A request the console's page opened ends in a console session: short tokens, a narrow reach.
  const via = request.client === 'console' ? ('console' as const) : undefined
  const session = v2.accounts.startSession(username, deviceId, {
    ...(options.verifiedBy === undefined ? {} : { verifiedBy: options.verifiedBy }),
    ...(options.trust === false ? { trust: false as const } : {}),
    ...(via === undefined ? {} : { via })
  })
  if (session === null) {
    refuse(response, 500, 'malformed')
    return false
  }
  const minted = v2.tokens.mintSession(username, deviceId, session.jti, tokenExpiry(session, ctx.v2.now(), SESSION_TTL_MS), via)
  const codes = options.codes === true ? v2.accounts.mintRecoveryCodes(username, session.jti) : null
  const proved = signInProvesPass({ by: options.verifiedBy, firstFactor: options.firstFactor ?? null, trust: options.trust !== false })
  // Only a desktop is marked, never a sandbox (v2-accounts.ts · trustMachine).
  if (proved) v2.accounts.trustMachine(username, deviceId)
  const pass = proved ? consolePass(ctx, request, username, deviceId, session.sitting ?? session.jti) : null
  finishRequest(
    ctx,
    request,
    { status: 201, body: { token: minted.token, exp: minted.exp, deviceId, username, hasPassword, ...(pass === null ? {} : { pass }) } },
    codes === null ? {} : { codes }
  )
  return true
}
