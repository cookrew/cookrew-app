/**
 * THE LINE PASS — ASKED OF THE ACCOUNT'S OWN REGISTRY, HELD, AND ASKED AGAIN
 * BEFORE IT RUNS OUT.
 *
 * A standalone relay (relay/) has no account store: it admits this Mac's line
 * on a pass the registry signed (registry/src/v2-relay-pass.ts) and checks it
 * offline (relay/src/pass.ts). This file is the desktop's half of asking for
 * one: POST /v2/me/relay-pass { node, role: 'line' } → 201 { pass, exp, node,
 * role }.
 *
 * THE SESSION NEVER COMES HERE. The cache is given `ask`, a function that
 * answers a Response; the app's is Accounts.authedResponse, which keeps the
 * token inside the accounts class. What the cache holds, and what is ever
 * offered to the line, is a pass — and only one that reads as a line pass, for
 * this node, this account and this device. A session token reads as none of
 * those (its scope is not `relay`), so the account's own credential cannot be
 * carried to a relay through here by mistake.
 *
 * WHAT IS CHECKED, AND WHAT IS NOT. The relay checks the signature against the
 * registry's key; this does not, and has no need to: a forged pass gets a
 * forger nothing but a refused dial. What is checked is everything that would
 * make this Mac carry a pass somewhere it should not, or time it wrongly.
 *
 * WHERE THE LINE GOES IS THE REGISTRY'S WORD, WITH THE PASS. The 201 names the
 * node's origin as the operator configured it (`origin`), and only an exact
 * https origin is taken: no path, query, fragment, credentials, default port
 * spelled out, case or spelling the URL parser would have to tidy up. No
 * origin, or any other, is no pass and so no line — never a guess at one.
 * Plain-http loopback is taken only from a cache built to (a test standing a
 * relay up without TLS); the app's boot never builds one. Nothing that uses
 * the origin follows a redirect: canvas-link's halves are plain Node requests,
 * which never do, and the renewal says `redirect: 'error'`.
 *
 * TIMED FROM ITS ARRIVAL, BY ITS OWN LIFETIME (exp − iat, the registry's two
 * numbers), never by comparing the registry's clock with this Mac's: a laptop
 * whose clock is an hour out still renews in time. The relay allows its own
 * clock 60 s either way (PASS_SKEW_MS), which ROTATE_AT leaves room for.
 *
 * EVERY REFUSAL WAITS, for as long as it deserves: a registry that offers no
 * relays (404) is not asked again for a quarter of an hour; one that names a
 * wait (429/503 retry-after) is taken at its word, within reason; anything
 * else backs off from seconds to minutes. The registry allows a device 30
 * passes a minute (RELAY_PASSES_PER_MINUTE); this asks for about one in six.
 */

export const LINE_PASS_PATH = '/v2/me/relay-pass'
/** A pass is a few hundred bytes; the answer around it is not allowed much more. */
export const PASS_BODY_MAX = 16 * 1024
/** relay/src/pass.ts · PASS_MAX_BYTES. */
export const PASS_TOKEN_MAX = 8 * 1024
/** Shorter than this and there is no time to use it; longer and it is not the pass this was written for. */
export const PASS_LIFETIME_MIN_MS = 30_000
export const PASS_LIFETIME_MAX_MS = 60 * 60_000

/** Fractions of a pass's lifetime, from its arrival. The next pass is asked for from here. */
export const REFRESH_AT = 0.6
/**
 * A held line asks its relay to take the next pass in place of this one from
 * here (relay-pass-line.ts): ninety seconds before the forced redial on a
 * ten-minute pass, room for the relay's one ask per 30 s to be repeated.
 */
export const RENEW_AT = 0.7
/** The last moment a line is dialled on it: a line dialled later would be cut almost at once. */
export const USABLE_UNTIL = 0.8
/** A held line not renewed by then is redialled onto a newer pass, whatever is riding (relay-pass-line.ts). */
export const ROTATE_AT = 0.85

export const RETRY_MIN_MS = 5_000
export const RETRY_MAX_MS = 5 * 60_000
/** 404: no relays at this registry, or not this node. */
export const NOT_OFFERED_MS = 15 * 60_000
/** 400/403: this device cannot hold a line. Asked again only on a new identity, or after this. */
export const REFUSED_MS = 30 * 60_000
/** 401, or no live session: the account's own surfaces deal with signing in again. */
export const UNAUTHENTICATED_MS = 2 * 60_000
/** A 201 that is not a line pass for this node and device. Something is wrong, and asking at once will not fix it. */
export const UNREADABLE_MS = 5 * 60_000
export const RETRY_AFTER_MIN_MS = 1_000
export const RETRY_AFTER_MAX_MS = 10 * 60_000

const BASE64URL = /^[A-Za-z0-9_-]+$/
/** Longer than any host name can make an origin. */
export const RELAY_ORIGIN_MAX = 256
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:\d{1,5}$/

export interface OriginRule {
  /** Take `http://127.0.0.1:<port>` as well. Tests only; the app never sets it. */
  readonly allowLoopbackOrigin?: boolean
}

/**
 * `value` if it is exactly an https origin, else null. Parsed, then compared
 * with what was written: whatever the parser had to change (case, a default
 * port, a trailing slash, an IDN, leading blanks) is not the exact origin.
 */
export function readRelayOrigin(value: unknown, rule: OriginRule = {}): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > RELAY_ORIGIN_MAX) return null
  if (rule.allowLoopbackOrigin === true && LOOPBACK_ORIGIN.test(value)) return value
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null
  // A trailing dot is another name to TLS and to a cookie jar, and no operator writes one.
  if (url.hostname.endsWith('.')) return null
  return url.origin === value ? value : null
}
const ID_MAX = 128

export interface LinePassIdentity {
  readonly username: string
  readonly deviceId: string
}

/** A line pass, as held. `token` is the credential; nothing else here is. */
export interface HeldLinePass {
  readonly token: string
  /** Where the registry said the node answers, checked by readRelayOrigin. The line dials it, and renews at it. */
  readonly origin: string
  readonly jti: string
  readonly node: string
  readonly username: string
  readonly deviceId: string
  /**
   * The sitting (sign-in) it was minted under. The relay renews a line only
   * onto a pass of the same one (relay/src/gate-pass.ts · sameLine).
   */
  readonly sid: string
  /**
   * Its exp BY THE REGISTRY'S CLOCK: compared only with another pass's, never
   * with this Mac's clock. The relay renews only onto a later one.
   */
  readonly exp: number
  readonly lifetimeMs: number
  /** By this Mac's clock, from here down. */
  readonly receivedAt: number
  readonly refreshAt: number
  readonly renewAt: number
  readonly usableUntil: number
  readonly rotateAt: number
  readonly expiresAt: number
}

export type LinePassUnreadable =
  | 'shape'
  | 'node'
  | 'role'
  | 'exp'
  | 'claims'
  | 'scope'
  | 'audience'
  | 'device'
  | 'account'
  | 'not_machine'
  | 'lifetime'
  | 'origin'

export type LinePassRead = { readonly ok: true; readonly pass: HeldLinePass } | { readonly ok: false; readonly reason: LinePassUnreadable }

const unreadable = (reason: LinePassUnreadable): LinePassRead => ({ ok: false, reason })

/** The claims half of a token, read without checking anything: the relay checks the signature. */
function claimsOf(token: string): Record<string, unknown> | null {
  if (token.length === 0 || token.length > PASS_TOKEN_MAX) return null
  const parts = token.split('.')
  if (parts.length !== 2 || !BASE64URL.test(parts[0]) || !BASE64URL.test(parts[1])) return null
  try {
    const raw: unknown = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= ID_MAX
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Who the claims name, against who this Mac is: why not, or null when they agree. */
function whoseClaims(claims: Record<string, unknown>, want: { node: string; identity: LinePassIdentity }): LinePassUnreadable | null {
  if (claims.scope !== 'relay') return 'scope'
  if (claims.aud !== `relay:${want.node}`) return 'audience'
  if (claims.role !== 'line') return 'role'
  if (claims.sub !== want.identity.username) return 'account'
  if (claims.dev !== want.identity.deviceId) return 'device'
  // The relay opens no line for a device the pass does not list as a machine (gate-pass.ts).
  if (!Array.isArray(claims.mach) || !claims.mach.includes(want.identity.deviceId)) return 'not_machine'
  return null
}

/** The 201's body, as a pass this Mac may dial `want.node` with — or why not. */
export function readLinePass(
  body: unknown,
  want: { readonly node: string; readonly identity: LinePassIdentity } & OriginRule,
  receivedAt: number
): LinePassRead {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return unreadable('shape')
  const { pass, exp, node, role, origin } = body as Record<string, unknown>
  if (typeof pass !== 'string') return unreadable('shape')
  if (node !== want.node) return unreadable('node')
  if (role !== 'line') return unreadable('role')
  const relayOrigin = readRelayOrigin(origin, want)
  if (relayOrigin === null) return unreadable('origin')
  const claims = claimsOf(pass)
  if (claims === null || !isId(claims.jti) || !isId(claims.sid) || !isTime(claims.iat) || !isTime(claims.exp)) return unreadable('claims')
  const whose = whoseClaims(claims, want)
  if (whose !== null) return unreadable(whose)
  if (exp !== claims.exp) return unreadable('exp')
  const lifetimeMs = claims.exp - claims.iat
  if (!(lifetimeMs >= PASS_LIFETIME_MIN_MS && lifetimeMs <= PASS_LIFETIME_MAX_MS)) return unreadable('lifetime')
  return {
    ok: true,
    pass: {
      token: pass,
      origin: relayOrigin,
      jti: claims.jti,
      node: want.node,
      username: want.identity.username,
      deviceId: want.identity.deviceId,
      sid: claims.sid,
      exp: claims.exp,
      lifetimeMs,
      receivedAt,
      refreshAt: receivedAt + lifetimeMs * REFRESH_AT,
      renewAt: receivedAt + lifetimeMs * RENEW_AT,
      usableUntil: receivedAt + lifetimeMs * USABLE_UNTIL,
      rotateAt: receivedAt + lifetimeMs * ROTATE_AT,
      expiresAt: receivedAt + lifetimeMs
    }
  }
}

/** One authenticated call to the account's own registry, answered as a Response. Never the token. */
export type PassAsk = (init: RequestInit) => Promise<{ readonly ok: true; readonly response: Response } | { readonly ok: false; readonly reason: string }>

export interface RelayPassCacheDeps {
  readonly node: string
  readonly ask: PassAsk
  /** Who this Mac is signed in as now; null with no account. Asked on every call. */
  readonly identity: () => LinePassIdentity | null
  readonly now?: () => number
  readonly random?: () => number
  /** OriginRule: a test's loopback relay. The app never sets it. */
  readonly allowLoopbackOrigin?: boolean
  readonly log?: (message: string) => void
}

export interface RelayPassCacheStatus {
  /** The pass held, with no part of the credential in it. */
  readonly held: { readonly expiresInMs: number } | null
  /** How long until the registry is asked again; 0 when it may be now. */
  readonly blockedForMs: number
  readonly lastRefusal: string | null
  readonly asks: number
}

export interface RelayPassCache {
  /** A pass a new line may be dialled on, for the identity now; null otherwise. */
  current(): HeldLinePass | null
  /** Is a pass wanted, and may the registry be asked for one now? */
  due(): boolean
  /** Ask, when due; one ask however many wait on it. Resolves to `current()`. */
  ensure(): Promise<HeldLinePass | null>
  /** The relay will not take this one: let it go, so the next dial asks afresh. */
  discard(jti: string): void
  clear(): void
  status(): RelayPassCacheStatus
}

const sameIdentity = (a: LinePassIdentity | null, b: LinePassIdentity | null): boolean =>
  a !== null && b !== null && a.username === b.username && a.deviceId === b.deviceId

/** `retry-after` in seconds, as a wait within bounds; null when there is none to read. */
const retryAfterMs = (response: Response): number | null => {
  const raw = response.headers.get('retry-after')
  if (raw === null || !/^\d+$/.test(raw.trim())) return null
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Number(raw.trim()) * 1000))
}

/** The body as JSON, refusing one larger than any pass answer. */
const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text()
  if (text.length > PASS_BODY_MAX) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

export function createRelayPassCache(deps: RelayPassCacheDeps): RelayPassCache {
  const now = deps.now ?? Date.now
  const random = deps.random ?? Math.random
  const log = deps.log ?? ((): void => undefined)
  let held: HeldLinePass | null = null
  /** The identity everything below was learned under: a different one starts from nothing. */
  let under: LinePassIdentity | null = null
  let blockedUntil = 0
  let blockedFor = 0
  let failures = 0
  let lastRefusal: string | null = null
  let asks = 0
  let inFlight: Promise<HeldLinePass | null> | null = null
  /** Said once per distinct reason: this runs on a clock. */
  let lastSaid: string | null = null

  const say = (message: string): void => {
    if (message === lastSaid) return
    lastSaid = message
    log(`relay pass line: ${message}`)
  }

  /** The identity now, and everything forgotten if it is not the one before. */
  const who = (): LinePassIdentity | null => {
    const identity = deps.identity()
    if (!sameIdentity(identity, under)) {
      held = null
      under = identity
      blockedUntil = 0
      blockedFor = 0
      failures = 0
      lastRefusal = null
    }
    return identity
  }

  const block = (ms: number, why: string): void => {
    blockedFor = ms
    blockedUntil = now() + ms
    lastRefusal = why
  }

  const backoff = (why: string): void => {
    failures += 1
    const base = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1))
    // Jitter over the top half, as canvas-link.ts · backoffFor: a fleet must not ask in one wave.
    block(Math.round(base / 2 + random() * (base / 2)), why)
    say(`could not get a pass (${why}); asking again in ${Math.round(blockedFor / 1000)} s`)
  }

  const current = (): HeldLinePass | null => {
    if (who() === null || held === null) return null
    return now() < held.usableUntil ? held : null
  }

  const due = (): boolean => {
    if (who() === null || now() < blockedUntil) return false
    return held === null || now() >= held.refreshAt
  }

  /** What one answer means: a pass held, or a wait. */
  const take = async (response: Response, asked: LinePassIdentity, at: number): Promise<void> => {
    const status = response.status
    if (status === 201) {
      const body = await readBody(response)
      const read = readLinePass(body, { node: deps.node, identity: asked, allowLoopbackOrigin: deps.allowLoopbackOrigin === true }, at)
      if (!read.ok) {
        block(UNREADABLE_MS, `unreadable:${read.reason}`)
        say(`the registry answered a pass this Mac will not carry (${read.reason}); not dialling on it`)
        return
      }
      // Asked under one account and answered after another signed in: not this Mac's to use.
      if (!sameIdentity(who(), asked)) return
      held = read.pass
      failures = 0
      blockedFor = 0
      blockedUntil = 0
      lastRefusal = null
      lastSaid = null
      return
    }
    response.body?.cancel().catch(() => undefined)
    if (status === 404) block(NOT_OFFERED_MS, 'not_offered')
    else if (status === 400 || status === 403) block(REFUSED_MS, `refused:${status}`)
    else if (status === 401) block(UNAUTHENTICATED_MS, 'unauthenticated')
    else {
      const wait = status === 429 || status === 503 ? retryAfterMs(response) : null
      if (wait !== null) block(wait, `busy:${status}`)
      else return backoff(`status:${status}`)
    }
    say(`the registry gave no pass (${lastRefusal}); asking again in ${Math.round(blockedFor / 1000)} s`)
  }

  const fetchOne = async (asked: LinePassIdentity): Promise<HeldLinePass | null> => {
    asks += 1
    try {
      const sent = await deps.ask({ method: 'POST', redirect: 'error', body: JSON.stringify({ node: deps.node, role: 'line' }) })
      if (!sent.ok) {
        if (sent.reason === 'session-expired' || sent.reason === 'no_account') block(UNAUTHENTICATED_MS, sent.reason)
        else backoff(sent.reason)
      } else await take(sent.response, asked, now())
    } catch (error) {
      backoff(error instanceof Error ? error.name : 'error')
    }
    return current()
  }

  const ensure = (): Promise<HeldLinePass | null> => {
    if (inFlight !== null) return inFlight
    const asked = who()
    if (asked === null || !due()) return Promise.resolve(current())
    const running = fetchOne(asked).finally(() => {
      inFlight = null
    })
    inFlight = running
    return running
  }

  return {
    current,
    due,
    ensure,
    discard: (jti) => {
      if (held?.jti === jti) held = null
    },
    clear: () => {
      held = null
      under = null
    },
    status: () => ({
      held: held === null ? null : { expiresInMs: Math.max(0, held.expiresAt - now()) },
      blockedForMs: Math.max(0, blockedUntil - now()),
      lastRefusal,
      asks
    })
  }
}
