import {
  LINE_PASS_PATH,
  NOT_OFFERED_MS,
  PASS_BODY_MAX,
  PASS_LIFETIME_MAX_MS,
  PASS_LIFETIME_MIN_MS,
  PASS_TOKEN_MAX,
  REFUSED_MS,
  RETRY_AFTER_MAX_MS,
  RETRY_AFTER_MIN_MS,
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  UNAUTHENTICATED_MS,
  UNREADABLE_MS,
  USABLE_UNTIL,
  readRelayOrigin,
  type LinePassIdentity,
  type OriginRule,
  type PassAsk
} from './relay-pass-line-cache'

/**
 * THE CALLER PASS — WHAT THIS DESKTOP CARRIES TO A RELAY NODE TO REACH ANOTHER
 * MACHINE OF ITS ACCOUNT, IN PLACE OF THE ACCOUNT SESSION.
 *
 * A standalone relay (relay/) has no account store, so a caller is admitted on
 * a pass the registry signed: POST /v2/me/relay-pass { node, role: 'caller' }
 * → 201 { pass, exp, node, role, origin }. Ten minutes long; the registry
 * mints a device thirty a minute at most.
 *
 * THE SESSION NEVER COMES HERE. As with the line pass (relay-pass-line-cache.ts)
 * the cache is handed `ask`, which answers a Response; the token stays inside
 * the accounts class. What is held, and what a node is ever offered, is a pass
 * that reads as a caller pass for this node, this account and this device. A
 * session token reads as none of those (its scope is not `relay`).
 *
 * HELD PER NODE, MINTED ON DEMAND: nothing here runs on a clock. A pass is
 * reused until 80% of its own lifetime (timed from its arrival, never by the
 * registry's clock), then the next call mints another. One ask per node
 * however many calls wait on it. A node that refuses a pass (401) has it let
 * go (`drop`), so the next call mints afresh.
 *
 * EVERY REFUSAL WAITS, as the line pass's do: 429/503 by their retry-after,
 * other failures backing off from seconds to minutes, 404 (the registry offers
 * no such node) a quarter of an hour. While a node waits, its calls go through
 * the registry relay as they always did (relay-caller-route.ts).
 *
 * A PASS IS NEVER LOGGED, nor its id.
 */

export const CALLER_PASS_PATH = LINE_PASS_PATH
/** Reused until this fraction of its lifetime, from its arrival; a fresh one is minted after. */
export const CALLER_REUSE_UNTIL = USABLE_UNTIL
export { NOT_OFFERED_MS, REFUSED_MS, RETRY_MIN_MS, UNAUTHENTICATED_MS }

/** relay/src/config-values.ts: a node id is its audience, relay:<id>. */
const NODE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const isRelayNodeId = (value: unknown): value is string => typeof value === 'string' && NODE_ID.test(value)

const BASE64URL = /^[A-Za-z0-9_-]+$/
const ID_MAX = 128
/** registry/src/v2-relay-pass.ts · machinesOf is bounded by the account's devices; this bounds what is read. */
const MACHINES_MAX = 256

export type CallerIdentity = LinePassIdentity

/** A caller pass, as held. `token` is the credential; nothing else here is. */
export interface HeldCallerPass {
  readonly token: string
  /** Where the registry said the node answers, an exact https origin. */
  readonly origin: string
  readonly jti: string
  readonly node: string
  /** The account's machines the node will carry this pass to. */
  readonly machines: readonly string[]
  readonly lifetimeMs: number
  /** By this Mac's clock, from here down. */
  readonly receivedAt: number
  readonly reuseUntil: number
  readonly expiresAt: number
}

export type CallerPassUnreadable =
  | 'shape'
  | 'node'
  | 'role'
  | 'exp'
  | 'claims'
  | 'scope'
  | 'audience'
  | 'device'
  | 'account'
  | 'machines'
  | 'lifetime'
  | 'origin'

export type CallerPassRead = { readonly ok: true; readonly pass: HeldCallerPass } | { readonly ok: false; readonly reason: CallerPassUnreadable }

const unreadable = (reason: CallerPassUnreadable): CallerPassRead => ({ ok: false, reason })
const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= ID_MAX
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The claims half of a token, read without checking anything: the node checks the signature. */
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

/** Who the claims name, against who this Mac is: why not, or null when they agree. */
function whoseClaims(claims: Record<string, unknown>, want: { node: string; identity: CallerIdentity }): CallerPassUnreadable | null {
  if (claims.scope !== 'relay') return 'scope'
  if (claims.aud !== `relay:${want.node}`) return 'audience'
  if (claims.role !== 'caller') return 'role'
  if (claims.sub !== want.identity.username) return 'account'
  if (claims.dev !== want.identity.deviceId) return 'device'
  const mach = claims.mach
  if (!Array.isArray(mach) || mach.length > MACHINES_MAX || !mach.every(isId)) return 'machines'
  return null
}

/** The 201's body, as a pass this Mac may carry to `want.node` — or why not. */
export function readCallerPass(
  body: unknown,
  want: { readonly node: string; readonly identity: CallerIdentity } & OriginRule,
  receivedAt: number
): CallerPassRead {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return unreadable('shape')
  const { pass, exp, node, role, origin } = body as Record<string, unknown>
  if (typeof pass !== 'string') return unreadable('shape')
  if (node !== want.node) return unreadable('node')
  if (role !== 'caller') return unreadable('role')
  const relayOrigin = readRelayOrigin(origin, want)
  if (relayOrigin === null) return unreadable('origin')
  const claims = claimsOf(pass)
  if (claims === null || !isId(claims.jti) || !isTime(claims.iat) || !isTime(claims.exp)) return unreadable('claims')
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
      machines: (claims.mach as string[]).map((id) => id.toLowerCase()),
      lifetimeMs,
      receivedAt,
      reuseUntil: receivedAt + lifetimeMs * CALLER_REUSE_UNTIL,
      expiresAt: receivedAt + lifetimeMs
    }
  }
}

export interface CallerPassesDeps {
  readonly ask: PassAsk
  /** Who this Mac is signed in as now; null with no account. Asked on every call. */
  readonly identity: () => CallerIdentity | null
  readonly now?: () => number
  readonly random?: () => number
  /** OriginRule: a test's loopback node. The app never sets it. */
  readonly allowLoopbackOrigin?: boolean
  readonly log?: (message: string) => void
}

export interface CallerPassStatus {
  readonly held: boolean
  readonly blockedForMs: number
  readonly lastRefusal: string | null
  readonly asks: number
}

export interface CallerPasses {
  /** A pass for that node: the one held while under 80% of its life, else a new one; null when none may be had now. */
  pass(node: string): Promise<HeldCallerPass | null>
  /** The node refused this pass: let it go, so the next call mints afresh. */
  drop(node: string, jti: string): void
  clear(): void
  status(node: string): CallerPassStatus
}

interface NodeState {
  readonly held: HeldCallerPass | null
  readonly blockedUntil: number
  readonly failures: number
  readonly lastRefusal: string | null
  readonly asks: number
}

const EMPTY: NodeState = { held: null, blockedUntil: 0, failures: 0, lastRefusal: null, asks: 0 }

const sameIdentity = (a: CallerIdentity | null, b: CallerIdentity | null): boolean =>
  a !== null && b !== null && a.username === b.username && a.deviceId === b.deviceId

/** `retry-after` in seconds, as a wait within bounds; null when there is none to read. */
const retryAfterMs = (response: Response): number | null => {
  const raw = response.headers.get('retry-after')?.trim()
  if (raw === undefined || !/^\d+$/.test(raw)) return null
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Number(raw) * 1000))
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

/** How long a refusal that is not a pass waits; null for one that backs off. */
const waitFor = (response: Response): { ms: number; why: string } | null => {
  const status = response.status
  if (status === 404) return { ms: NOT_OFFERED_MS, why: 'not_offered' }
  if (status === 400 || status === 403) return { ms: REFUSED_MS, why: `refused:${status}` }
  if (status === 401) return { ms: UNAUTHENTICATED_MS, why: 'unauthenticated' }
  const named = status === 429 || status === 503 ? retryAfterMs(response) : null
  return named === null ? null : { ms: named, why: `busy:${status}` }
}

export function createCallerPasses(deps: CallerPassesDeps): CallerPasses {
  const now = deps.now ?? Date.now
  const random = deps.random ?? Math.random
  const log = deps.log ?? ((): void => undefined)
  const states = new Map<string, NodeState>()
  const inFlight = new Map<string, Promise<HeldCallerPass | null>>()
  /** The identity everything held was learned under: a different one starts from nothing. */
  let under: CallerIdentity | null = null

  const who = (): CallerIdentity | null => {
    const identity = deps.identity()
    if (!sameIdentity(identity, under)) {
      states.clear()
      under = identity
    }
    return identity
  }
  const stateOf = (node: string): NodeState => states.get(node) ?? EMPTY
  const update = (node: string, patch: Partial<NodeState>): void => void states.set(node, { ...stateOf(node), ...patch })

  const block = (node: string, ms: number, why: string): void => {
    update(node, { blockedUntil: now() + ms, lastRefusal: why })
    log(`relay caller: no pass for node ${node} (${why}); asking again in ${Math.round(ms / 1000)} s`)
  }
  const backoff = (node: string, why: string): void => {
    const failures = stateOf(node).failures + 1
    const base = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1))
    update(node, { failures })
    // Jitter over the top half, as the line pass does: a fleet must not ask in one wave.
    block(node, Math.round(base / 2 + random() * (base / 2)), why)
  }

  const usable = (node: string): HeldCallerPass | null => {
    const held = stateOf(node).held
    return held !== null && now() < held.reuseUntil ? held : null
  }

  const take = async (node: string, response: Response, asked: CallerIdentity): Promise<void> => {
    if (response.status !== 201) {
      response.body?.cancel().catch(() => undefined)
      const wait = waitFor(response)
      return wait === null ? backoff(node, `status:${response.status}`) : block(node, wait.ms, wait.why)
    }
    const read = readCallerPass(await readBody(response), { node, identity: asked, allowLoopbackOrigin: deps.allowLoopbackOrigin === true }, now())
    if (!read.ok) return block(node, UNREADABLE_MS, `unreadable:${read.reason}`)
    // Asked under one account and answered after another signed in: not this Mac's to carry.
    if (!sameIdentity(who(), asked)) return
    update(node, { held: read.pass, failures: 0, blockedUntil: 0, lastRefusal: null })
  }

  const mint = async (node: string, asked: CallerIdentity): Promise<HeldCallerPass | null> => {
    update(node, { asks: stateOf(node).asks + 1 })
    try {
      const sent = await deps.ask({ method: 'POST', redirect: 'error', body: JSON.stringify({ node, role: 'caller' }) })
      if (sent.ok) await take(node, sent.response, asked)
      else if (sent.reason === 'session-expired' || sent.reason === 'no_account') block(node, UNAUTHENTICATED_MS, sent.reason)
      else backoff(node, sent.reason)
    } catch (error) {
      backoff(node, error instanceof Error ? error.name : 'error')
    }
    return usable(node)
  }

  const pass = (node: string): Promise<HeldCallerPass | null> => {
    const asked = who()
    if (asked === null || !isRelayNodeId(node)) return Promise.resolve(null)
    const held = usable(node)
    if (held !== null) return Promise.resolve(held)
    const running = inFlight.get(node)
    if (running !== undefined) return running
    if (now() < stateOf(node).blockedUntil) return Promise.resolve(null)
    const started = mint(node, asked).finally(() => inFlight.delete(node))
    inFlight.set(node, started)
    return started
  }

  return {
    pass,
    drop: (node, jti) => {
      if (stateOf(node).held?.jti === jti) update(node, { held: null })
    },
    clear: () => {
      states.clear()
      under = null
    },
    status: (node) => {
      const state = stateOf(node)
      return { held: state.held !== null, blockedForMs: Math.max(0, state.blockedUntil - now()), lastRefusal: state.lastRefusal, asks: state.asks }
    }
  }
}
