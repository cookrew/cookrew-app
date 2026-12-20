import { FRESH_MS } from './v2-session-age'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { V2Accounts, type V2Account, type V2Device } from './v2-accounts'
import { V2Seats } from './v2-seats'
import { SESSION_TTL_MS, V2Tokens, type V2Claims } from './v2-tokens'
import { Limiter, callerAddress } from './v2-limiter'
import { passwordGate } from './v2-hash-gate'
import { createFactorState, type FactorState } from './v2-factor-state'
import { JoinCodes } from './v2-join-codes'
import { createRenewNonces, type RenewNonces } from './v2-renew'
import { v2Error, type V2Error } from './v2-copy'
import type { LegacyIdentity } from './v2-migrate-routes'
import type { DoorRecord } from './doors'
import type { DesktopPresence } from './v2-fleet'
import type { NamesFeature } from './names'
import { createHelloBurn, helloBurnTtlMs, type HelloBurn } from './hello-nonces'
import { V2Events } from './v2-events'
import { V2Links } from './v2-links'
import { OAuthFlows } from './v2-oauth-flows'
import { createProviders, type OAuthConfig, type OAuthProvider } from './v2-oauth-providers'
import type { ProviderId } from '../../src/shared/oauth'
import { HELLO_SKEW_MS } from './hello-verify'
import { AuthRequests, type AuthRequest } from './auth-requests'
import { createPush, type PushFeature, type PushOptions } from './v2-push-vapid'
import { V2PushSubscriptions } from './v2-push-store'
import { createRelayPasses, type RelayPassFeature, type RelayPassOptions } from './v2-relay-pass'
import { createCloud, providerNames, type CloudFeature, type CloudOptions } from './v2-cloud'
import { Rooms } from './v2-rooms'
import { RoomInvites } from './v2-room-invites'
import { hostedMayAsk, isHosted } from './hosted-scope'
// How an answer is written, and the same-origin rule: the relay's own
// (relay/src/answer.ts), re-exported so the registry depends on the relay and
// never the reverse.
import { PRIVATE, sameOrigin, v2Json } from '../../relay/src/answer'
export { PRIVATE, sameOrigin, v2Json }

/**
 * IDENTITY v2 — THE PLUMBING EVERY /v2 ROUTE SHARES.
 *
 * How the half is assembled, who is asking, and how an answer is written.
 * It lives apart from the routes because there are now two files of them —
 * accounts and seats — and a second copy of "is this person signed in" would
 * be a second opinion about it.
 *
 * Three rules hold across every answer under /v2:
 *   · private, no-store. Every one of these is about one reader.
 *   · a refusal is `{error, message}` where the message is a sentence.
 *   · a cookie-carried write from another site is refused, not performed.
 */

/**
 * THE BROWSER'S SESSION COOKIE, AND WHY ITS NAME BEGINS WITH `__Host-`.
 *
 * It was `cr_session`, a host-only cookie — and reach v2.1 introduces
 * attacker-influenced names under `*.d.cookrew.dev`. A document served from
 * one of those is same-site with cookrew.dev, and a same-site document may set
 * a cookie with `Domain=cookrew.dev`, which then arrives on every request to
 * cookrew.dev alongside the real one. `sessionTokenOf` takes the first match,
 * so a stranger could choose which session the registry believed it was
 * talking to: session fixation, by writing a cookie from a subdomain.
 *
 * The `__Host-` prefix is the browser-enforced answer. A cookie with this
 * prefix is REFUSED unless it is Secure, Path=/, and carries no Domain at all
 * — which means no subdomain of ours, however it is obtained, can write one.
 * All three attributes are therefore not optional here, and `Secure` is set
 * unconditionally rather than only over https: without it the prefix rule
 * rejects the cookie outright, and every current browser accepts a Secure
 * cookie over http://localhost, which is the only place we are not on https.
 *
 * NO DUAL READ. The old name is not accepted for a release: accepting it is
 * precisely the shadowing hole this closes, and every live session was ended
 * by the v2 rollout in any case. The cost is that everyone signs in once more.
 */
export const SESSION_COOKIE = '__Host-cr_session'
const COOKIE_VALUE = /^[A-Za-z0-9._-]+$/

export interface V2Identity {
  accounts: V2Accounts
  tokens: V2Tokens
  /** See V2Options.secondStep. */
  secondStep: 'required' | 'legacy'
  /** See V2Options.freshWindowMs. */
  freshWindowMs: number
  /** The registry's clock, injected by tests. */
  now: () => number
  /** Who may open which door — phase 5's fact. */
  seats: V2Seats
  /** Per-IP on claiming, per username+IP on signing in. The contract's numbers. */
  /** Per-IP on claiming, per username+IP on signing in, loose on lookups. */
  limits: {
    accounts: Limiter
    sessions: Limiter
    lookups: Limiter
    hello: Limiter
    /** Redeeming a join code, per address. */
    join: Limiter
    /** Minting one, per account — an hour's window, not a minute's. */
    joinCodes: Limiter
    /** A host minting sandbox codes, per account: its own key, so VMs never spend the owner's six. */
    sandboxCodes: Limiter
    /** A host tearing sandboxes down, per account. */
    sandboxRevokes: Limiter
    /** A host replacing a sandbox's guest list, per account. */
    sandboxGuests: Limiter
    /** Changing a room's members or owner, or leaving one, per account (src/shared/rooms.ts: ten an hour). */
    rooms: Limiter
    /** Minting a room's invite link, per account (src/shared/room-invites.ts: thirty an hour). */
    roomInvites: Limiter
    /** Joining a room by an invite link, per account (sixty an hour). */
    roomInviteAccepts: Limiter
    /** Renewing a session, per DEVICE — see v2-renew for why not per address. */
    renew: Limiter
    /** Starting and redeeming a provider trip, per address. */
    oauth: Limiter
  }
  /** Nonces handed out for a renewal signature: single-use, two minutes. */
  renewNonces: RenewNonces
  /** Live join codes: one per account, ten minutes, in memory. */
  joinCodes: JoinCodes
  /**
   * Hello nonces already spent. In memory and only for the freshness window —
   * see hello-nonces.ts for why outliving the window would protect nothing.
   */
  helloNonces: HelloBurn
  /** Addresses whose X-Forwarded-For may be believed. Empty by default. */
  trustedProxies: readonly string[]
  /** Phase 4: passkeys, authenticators, pending sign-ins and approvals. */
  factors: FactorState
  /** Identity v3: account:changed, the roster's own feed. */
  events: V2Events
  /** Which provider identities open which account. */
  links: V2Links
  /** Third-party sign-in. An empty `providers` is the off state. */
  /** `log`: why a provider trip did not finish (v2-oauth-routes.ts · tripNote); operational lines only. */
  oauth: { providers: ReadonlyMap<ProviderId, OAuthProvider>; flows: OAuthFlows; log: (message: string) => void }
  /**
   * The canonical public origin, when the deployment knows it. WebAuthn
   * compares an assertion's origin and rpId against a string; null means
   * "use the Host", which is what a dev binary and a test do.
   */
  origin: string | null
  /**
   * AUTH.COOKREW.DEV, when this deployment serves it: the auth origin and the
   * requests in flight there. Null is the off state, and an off registry
   * answers every /v2/auth route 404, which is how a new client knows to fall
   * back to its own sheet.
   */
  auth: { origin: string; requests: AuthRequests; log: (message: string) => void } | null
  /**
   * CONSOLE.COOKREW.DEV, when this deployment answers one: the only origin a
   * page may call the registry's API from (CORS, compared whole). The console
   * is a static site hosted elsewhere and this process serves none of it. Null
   * means no page is answered at all, only callers that are not browsers.
   */
  consoleOrigin: string | null
  /**
   * API.COOKREW.DEV, when this deployment splits its hosts (0.6.0): the one
   * name /v1, /v2 and the relay path answer on (api-host.ts). Null is a
   * registry that is one host, which is what a dev binary and the older suites
   * run; then nothing is routed by this name.
   */
  apiOrigin: string | null
  /**
   * PHONE PUSH (HITL phase 4): the VAPID key and the outbound post. Null when
   * the deployment named no key, and every /v2/me/push route answers push_off.
   */
  push: PushFeature | null
  /** Which browsers each account asked to be told. Kept with push off too, so a delete still takes them. */
  pushSubscriptions: V2PushSubscriptions
  /**
   * PASSES FOR STANDALONE RELAYS (v2-relay-pass.ts): the relays this registry
   * signs for, and the limiter. Null is the off state, and POST
   * /v2/me/relay-pass answers 404.
   */
  relayPasses: RelayPassFeature | null
  /**
   * COOKREW CLOUD (v2-cloud.ts): model passes, provider offers and sandbox
   * orders. Always present; with no provider offering, its routes answer
   * not_offered and not_found.
   */
  cloud: CloudFeature
  /** ROOMS (v2-rooms.ts): the shared workspace on a sandbox, its owner and members. */
  rooms: Rooms
  /** ROOM INVITE LINKS (v2-room-invites.ts): minted by a room's owner, opened by anyone signed in. */
  roomInvites: RoomInvites
}

export interface V2Options {
  /** Where a store's own sentence goes — a seat cap reached, and the like. */
  log?: (message: string) => void
  limits?: {
    accountsPerMinute: number
    sessionsPerMinute: number
    lookupsPerMinute?: number
    helloPerMinute?: number
    joinPerMinute?: number
    joinCodesPerHour?: number
    sandboxCodesPerHour?: number
    sandboxRevokesPerHour?: number
    sandboxGuestsPerHour?: number
    roomChangesPerHour?: number
    roomInvitesPerHour?: number
    roomInviteAcceptsPerHour?: number
    renewPerMinute?: number
    oauthPerMinute?: number
  }
  trustedProxies?: readonly string[]
  now?: () => number
  /** The origin a browser sees — https://cookrew.dev in production. */
  origin?: string
  /** Client ids and secrets. Absent means no provider and no button. */
  oauth?: OAuthConfig
  /** The auth origin (https://auth.cookrew.dev). Absent: the one sign-in page is off. */
  authOrigin?: string
  /** The console's origin (https://console.cookrew.dev). Absent: no page may call the API. */
  consoleOrigin?: string
  /** The API's own origin (https://api.cookrew.dev). Absent: one host answers everything. */
  apiOrigin?: string
  /**
   * AUTH UX 2026-11-09: 'required' (the default, and the only thing main.ts
   * ever builds) issues no session without a second step. 'legacy' is the
   * ladder as it was before the ruling — approve as a rung, a password alone
   * on a known device — kept ONLY so the suites that use a sign-in as setup
   * for something else can keep doing so. It is a code option and nothing
   * else: no flag, no environment variable reaches it.
   */
  secondStep?: 'required' | 'legacy'
  /**
   * The sensitive acts' window (v2-session-age.ts · FRESH_MS, five minutes).
   * Only ever narrowed: a suite proving that a stolen session is refused sets 0.
   */
  freshWindowMs?: number
  /** The VAPID key pair and subject (environment only, v2-push-vapid.ts). Absent: push is off. */
  push?: PushOptions
  /** The standalone relays to sign passes for (v2-relay-pass.ts). Absent or empty: off. A bad node id throws. */
  relay?: RelayPassOptions
  /** Cookrew Cloud: which accounts are providers (--providers), its limits, its clock. */
  cloud?: CloudOptions
  /** More names no sign-up may claim, beside the providers': the operator's (ops-routes.ts), so a missing account is never there for the taking. */
  reserved?: readonly string[]
}

/**
 * Build the v2 half from a data directory. One function so a deployment, a
 * test and the dev binary all assemble it the same way — the store and the
 * token key have to agree about revocation, and that wiring is easy to get
 * subtly wrong twice.
 */
export function createV2(base: string, options: V2Options = {}): V2Identity {
  const pushSubscriptions = new V2PushSubscriptions(base, options.now)
  // A push subscription lives as long as the sign-in that filed it: it goes when that ends (v2-push-live.ts).
  // Every provider this registry names is reserved: no sign-up may claim one (v2-cloud.ts).
  const providers = providerNames(options.cloud)
  const accounts = new V2Accounts(base, options.now, (account) => pushSubscriptions.prune(account), [...providers, ...(options.reserved ?? [])])
  const events = new V2Events(options.now)
  // Rooms are made after the cloud (a room reads its order's end), and the cloud may settle an order while it starts.
  let rooms: Rooms | null = null
  const cloud = createCloud(base, {
    accounts,
    events,
    now: options.now ?? Date.now,
    options: options.cloud,
    log: options.log,
    settled: (order) => rooms?.orderSettled(order.user, order.deviceId, order.orderId)
  })
  // Every path that changes an account's devices, or deletes it, is seen by Cookrew Cloud.
  accounts.watchStanding((username) => cloud.standing(username))
  const roomsFeature = new Rooms(base, options.now ?? Date.now, {
    accounts,
    endsAtOf: (orderId) => cloud.orders.get(orderId)?.endsAt,
    orderOver: (orderId) => {
      const state = cloud.orders.get(orderId)?.state
      return state === 'ended' || state === 'failed'
    },
    log: options.log
  })
  rooms = roomsFeature
  // And by the rooms: a room ends with its sandbox, and follows its guest list (v2-rooms.ts).
  accounts.watchStanding((username) => roomsFeature.standing(username))
  roomsFeature.migrate()
  const factors = createFactorState(base, { now: options.now })
  const roomInvites = new RoomInvites({
    rooms: roomsFeature,
    now: options.now ?? Date.now,
    standsDown: (username) => factors.store.mustChangePassword(username)
  })
  const tokens = new V2Tokens(base, {
    revoked: () => new Set(accounts.revokedIds()),
    // Model passes taken back are their own list (/v2/keys/models), never grown into /v2/keys.
    modelRevoked: () => new Set(cloud.passes.revokedIds()),
    now: options.now
  })
  return {
    cloud,
    rooms: roomsFeature,
    roomInvites,
    accounts,
    tokens,
    seats: new V2Seats(base, options.now, options.log),
    limits: {
      accounts: new Limiter(options.limits?.accountsPerMinute ?? 10, 60_000, options.now),
      sessions: new Limiter(options.limits?.sessionsPerMinute ?? 5, 60_000, options.now),
      lookups: new Limiter(options.limits?.lookupsPerMinute ?? 60, 60_000, options.now),
      // A light one: the /me page checks a hello per candidate address per
      // desktop; sixty a minute leaves that alone and still caps a client
      // asking the registry to verify signatures for sport.
      hello: new Limiter(options.limits?.helloPerMinute ?? 60, 60_000, options.now),
      join: new Limiter(options.limits?.joinPerMinute ?? 5, 60_000, options.now),
      // AN HOUR, not a minute. Minting is a deliberate act a person does a
      // handful of times in a life; the window that catches a device quietly
      // keeping a supply of live codes is a long one, not a fast one.
      joinCodes: new Limiter(options.limits?.joinCodesPerHour ?? 6, 60 * 60_000, options.now),
      // A HOST STARTS VMS ON ITS OWN, so thirty an hour rather than six: more
      // than a busy host and still far less than a supply of live codes.
      sandboxCodes: new Limiter(options.limits?.sandboxCodesPerHour ?? 30, 60 * 60_000, options.now),
      sandboxRevokes: new Limiter(options.limits?.sandboxRevokesPerHour ?? 120, 60 * 60_000, options.now),
      sandboxGuests: new Limiter(options.limits?.sandboxGuestsPerHour ?? 60, 60 * 60_000, options.now),
      rooms: new Limiter(options.limits?.roomChangesPerHour ?? 10, 60 * 60_000, options.now),
      roomInvites: new Limiter(options.limits?.roomInvitesPerHour ?? 30, 60 * 60_000, options.now),
      roomInviteAccepts: new Limiter(options.limits?.roomInviteAcceptsPerHour ?? 60, 60 * 60_000, options.now),
      renew: new Limiter(options.limits?.renewPerMinute ?? 5, 60_000, options.now),
      oauth: new Limiter(options.limits?.oauthPerMinute ?? 20, 60_000, options.now)
    },
    joinCodes: new JoinCodes(options.now),
    renewNonces: createRenewNonces(options.now),
    helloNonces: createHelloBurn(helloBurnTtlMs(HELLO_SKEW_MS)),
    trustedProxies: options.trustedProxies ?? [],
    factors,
    events,
    links: new V2Links(accounts, options.now),
    oauth: {
      providers: createProviders(options.oauth, { now: options.now }),
      flows: new OAuthFlows(options.now),
      log: options.log ?? (() => undefined)
    },
    origin: options.origin ?? null,
    secondStep: options.secondStep ?? 'required',
    freshWindowMs: Math.min(options.freshWindowMs ?? FRESH_MS, FRESH_MS),
    now: options.now ?? Date.now,
    consoleOrigin: options.consoleOrigin ?? null,
    apiOrigin: options.apiOrigin ?? null,
    push: createPush(options.push, options.now),
    pushSubscriptions,
    relayPasses: createRelayPasses(options.relay, options.now),
    auth:
      options.authOrigin === undefined
        ? null
        : { origin: options.authOrigin, requests: new AuthRequests(options.authOrigin, options.now), log: options.log ?? (() => undefined) }
  }
}

export interface V2Context {
  method: string
  parts: string[]
  request: IncomingMessage
  response: ServerResponse
  v2: V2Identity
  /** https, so the cookie is marked Secure. Never guessed from the request alone. */
  secure: boolean
  decode: (value: string) => string | null
  /**
   * The directory, for the routes that answer about a team. Optional because a
   * registry can run without one, and a seat at a door nobody serves is a 404
   * rather than a crash.
   */
  doors?: { get: (handle: string, name: string) => DoorRecord | null }
  /**
   * REACH v2.1 — the DNS zone and the ACME client, when this deployment was
   * given one. Absent → the cert route answers 503 and the reach card carries
   * `names: false`, which is the truth rather than a missing field.
   */
  names?: NamesFeature
  /**
   * An account is being deleted: take what it holds outside /v2 (listings, stars,
   * live lines, the v1 key). Synchronous, and called before the account goes.
   */
  accountGone?: (account: V2Account) => void
  /**
   * The v1 identity service, for the migration routes only (phase 6): a
   * handle it knows is RESERVED for the key that holds it. Absent on a
   * registry with no v1 credentials, where nothing has to be migrated.
   */
  legacy?: LegacyIdentity
  /**
   * Whether each of an account's desktops holds its relay line now,
   * and when it last did (v2-canvas-relay.ts owns the lines). Absent → every
   * desktop reads offline, which is the truth for a registry with no relay.
   */
  presence?: (username: string) => ReadonlyMap<string, DesktopPresence>
  /**
   * WHICH HOST THIS REQUEST ARRIVED ON, on a registry that splits them:
   * 'api' (api-host.ts: no cookie, the console the only page) or 'auth'
   * (auth-host.ts). Absent on a registry that is one host.
   */
  via?: 'api' | 'auth'
  /**
   * SET ONLY ON THE AUTH ORIGIN: the request this browser claimed. Its device
   * is the only device any sign-in here may attach, and a finished sign-in
   * here becomes a one-use code for that request instead of a session.
   */
  auth?: { request: AuthRequest }
}

// ── answers ──────────────────────────────────────────────────────────────

export const refuse = (
  response: ServerResponse,
  code: number,
  error: V2Error,
  subject?: string,
  headers: Record<string, string> = {}
): void => v2Json(response, code, v2Error(error, subject), headers)

export function noContent(response: ServerResponse, headers: Record<string, string> = {}): void {
  response.writeHead(204, { ...PRIVATE, ...headers })
  response.end()
}

export function head(response: ServerResponse, code: number): void {
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...PRIVATE })
  response.end()
}

/** Secure, Path=/, no Domain — the three the `__Host-` prefix requires. */
export const cookie = (token: string): string =>
  `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; HttpOnly; SameSite=Lax; Secure`
export const clearedCookie = (): string =>
  `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`

// ── reading who is asking ────────────────────────────────────────────────

export function sessionTokenOf(request: IncomingMessage, mode: 'any' | 'bearer' = 'any'): string | null {
  const auth = request.headers.authorization ?? ''
  if (auth.startsWith('Bearer ')) {
    const value = auth.slice(7).trim()
    return COOKIE_VALUE.test(value) ? value : null
  }
  if (mode === 'bearer') return null
  // ONLY the prefixed name. The old one is never read: a cookie a subdomain
  // could have written is exactly what this stopped being willing to believe.
  const found = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9._-]+)`).exec(request.headers.cookie ?? '')
  return found?.[1] ?? null
}

export interface Signed {
  claims: V2Claims
  account: V2Account
  device: V2Device
}

/**
 * The account behind a request, or null. The signature is checked by the token
 * layer (which also refuses a revoked device); the store answers the half a
 * signature cannot — was this session ended, is this device still attached.
 *
 * A CONSOLE SESSION IS NOT ONE, UNLESS THE CALLER ASKS FOR ITS KIND. Its token
 * lives where a page's script could read it, so a route that never thought
 * about the console must not find itself answering one: opening a passkey
 * request, linking a provider, publishing, seating. The few routes that are
 * the console's say so here (`console: true`); the allow-list ahead of every
 * route (console-scope.ts) is the first lock, and this is the second.
 */
export function signedIn(
  request: IncomingMessage,
  v2: V2Identity,
  mode: 'any' | 'bearer' = 'any',
  allow: { console?: boolean; pending?: boolean } = {}
): Signed | null {
  const token = sessionTokenOf(request, mode)
  if (token === null) return null
  const claims = v2.tokens.verify(token, 'session')
  if (claims === null) return null
  if (claims.via === 'console' && allow.console !== true) return null
  const found = v2.accounts.authenticate(claims)
  if (found === null) return null
  // A PHONE NOT KEPT YET OPENS NOTHING (owner 2026-11-17): not the account,
  // not the relay, not a Mac. Its session is good for one question, asked
  // where a route says so (the phone pass, which answers "not kept yet").
  if (found.device.phonePending !== undefined && allow.pending !== true) return null
  // A HOSTED SANDBOX OPENS ITS OWN BOOT AND NOTHING ELSE (hosted-scope.ts), on
  // whichever credential this host chose, on every page and route. The one
  // request with no address is the relay asking who a caller is, and the
  // relay holds a sandbox to itself on its own (v2-canvas-relay.ts · callerOf).
  if (isHosted(found.device) && request.url !== undefined && !hostedMayAsk(request.method ?? 'GET', request.url, claims.dev)) return null
  return { claims, account: found.account, device: found.device }
}

/**
 * IS THIS A HOSTED SANDBOX ASKING OUTSIDE ITS BOOT? Judged on the credential
 * `mode` reads, which must be the one the routes that follow will read: each
 * host asks after it has chosen (server.ts for the apex and the API host,
 * auth-host.ts after it set the bearer aside). True means answer 403
 * sandbox_device; signedIn refuses the same request again on its own.
 */
export function hostedOutOfScope(request: IncomingMessage, v2: V2Identity, mode: 'any' | 'bearer' = 'any'): boolean {
  const path = request.url ?? ''
  if (path === '/api/m' || path.startsWith('/api/m/') || path.startsWith('/api/m?')) return false
  const claims = v2.tokens.verify(sessionTokenOf(request, mode), 'session')
  if (claims === null) return false
  const device = v2.accounts.get(claims.sub)?.devices.find((d) => d.id === claims.dev)
  return isHosted(device) && !hostedMayAsk(request.method ?? 'GET', path, claims.dev)
}

/** For server.ts's `accountOf`: the username a v2 session names, or null. */
export function v2AccountOf(request: IncomingMessage, v2: V2Identity, mode: 'any' | 'bearer' = 'any'): string | null {
  return signedIn(request, v2, mode)?.account.username ?? null
}

/**
 * MAY THIS WRITE BE CARRIED OUT, by where it says it came from.
 *
 * On the API host no cookie is read, so the question is only which PAGE may
 * write: the console's, compared whole, and no other. No Origin at all is an
 * app. Everywhere else it is the same-origin rule below.
 */
export function writeOriginOk(ctx: Pick<V2Context, 'request' | 'v2' | 'via'>): boolean {
  if (ctx.via !== 'api') return sameOrigin(ctx.request)
  const origin = ctx.request.headers.origin
  if (origin === undefined) return true
  return typeof origin === 'string' && ctx.v2.consoleOrigin !== null && origin === ctx.v2.consoleOrigin
}

/** The address the limiter counts by. Never an identity — see v2-limiter.ts. */
export const asking = (ctx: V2Context): string =>
  callerAddress(ctx.request.headers, ctx.request.socket.remoteAddress, ctx.v2.trustedProxies)

/**
 * IS THE HASHER FULL? Asked before a password route does anything, so an
 * overload is a 503 a client can retry rather than a request that waits
 * behind thirty others for a stretch it will time out on.
 */
export function overloaded(response: ServerResponse): boolean {
  if (!passwordGate.overloaded) return false
  refuse(response, 503, 'busy', undefined, { 'retry-after': '5' })
  return true
}
