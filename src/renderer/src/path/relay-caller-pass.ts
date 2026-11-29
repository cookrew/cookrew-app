/**
 * THE CONSOLE'S CALLER PASSES, ONE PER STANDALONE RELAY NODE.
 *
 * A node has no account store: it admits a caller on a pass the registry
 * signed (POST /v2/me/relay-pass { node, role: 'caller' } → 201 { pass, exp,
 * node, role, origin }), asked for with the console session. The pass, and
 * never the session, is what a node is shown (relay-node-line.ts).
 *
 *   minted on demand    the first sealed request to a machine at that node asks
 *   reused              until 80% of its life, timed from its arrival by its own
 *                       lifetime (exp − iat), never by the registry's clock
 *   single flight       one ask per node however many requests wait on it
 *   backed off          a 429 or 503 is taken at its retry-after, within reason;
 *                       any other 5xx or no answer doubles from 5 s to 5 min
 *   dropped             when the node refuses it (401), so the next ask mints
 *
 * WHAT IS CHECKED: that the answer is a CALLER pass for THIS node, at the
 * origin the desktops list named for it (claims scope `relay`, aud
 * `relay:<node>`, role `caller`, exp as the body says, a sane lifetime). The
 * signature is the node's to check. A pass is never logged, and none of this
 * says anything: nothing here logs at all.
 */

export const CALLER_PASS_PATH = '/v2/me/relay-pass'
/** Fraction of a pass's life it is used for; a new one is asked for from here. */
export const CALLER_PASS_REUSE_UNTIL = 0.8
export const RETRY_MIN_MS = 5_000
export const RETRY_MAX_MS = 5 * 60_000
/** 404: no relays at this registry, or not this node. */
export const NOT_OFFERED_MS = 15 * 60_000
/** 400/403: this page may not hold a caller pass. */
export const REFUSED_MS = 30 * 60_000
/** 401: the console session's own keeper deals with signing in again. */
export const UNAUTHENTICATED_MS = 60_000
/** A 201 that is not a caller pass for this node. */
export const UNREADABLE_MS = 5 * 60_000
const RETRY_AFTER_MIN_MS = 1_000
const RETRY_AFTER_MAX_MS = 10 * 60_000
const LIFETIME_MIN_MS = 30_000
const LIFETIME_MAX_MS = 60 * 60_000
/** relay/src/pass.ts · PASS_MAX_BYTES. */
const PASS_MAX = 8 * 1024
const BODY_MAX = 16 * 1024
const TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

/** The registry, asked with the console session; null when there is none (signed out). */
export type CallerPassAsk = (body: { readonly node: string; readonly role: 'caller' }) => Promise<Response | null>

export interface CallerPassDeps {
  readonly ask: CallerPassAsk
  readonly now?: () => number
  readonly random?: () => number
}

export interface CallerPasses {
  /** A pass for this node, at this origin: the one held while it is young, else a new one; null when none can be had now. */
  get(node: string, origin: string): Promise<string | null>
  /** The node refused this pass: let it go (a pass held since is kept). */
  drop(node: string, pass: string): void
  /** Forget every pass and every wait: signed out. */
  clear(): void
}

interface Held {
  readonly token: string
  readonly origin: string
  readonly usableUntil: number
}

interface Wait {
  readonly until: number
  readonly failures: number
}

/** A copy of the map without one key: what is held is replaced, never changed in place. */
const without = <V>(map: ReadonlyMap<string, V>, key: string): Map<string, V> => new Map([...map].filter(([at]) => at !== key))

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The claims half of a pass, read without checking anything: the node checks the signature. */
function claimsOf(token: string): Record<string, unknown> | null {
  if (token.length > PASS_MAX || !TOKEN.test(token)) return null
  try {
    const half = token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')
    const json = new TextDecoder().decode(Uint8Array.from(atob(half), (letter) => letter.charCodeAt(0)))
    const parsed: unknown = JSON.parse(json)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** The 201's body as a caller pass for this node at this origin, or null. */
export function readCallerPass(body: unknown, want: { readonly node: string; readonly origin: string }, receivedAt: number): Held | null {
  if (!isRecord(body) || typeof body.pass !== 'string') return null
  if (body.node !== want.node || body.role !== 'caller' || body.origin !== want.origin) return null
  const claims = claimsOf(body.pass)
  if (claims === null || claims.scope !== 'relay' || claims.aud !== `relay:${want.node}` || claims.role !== 'caller') return null
  if (!isTime(claims.iat) || !isTime(claims.exp) || body.exp !== claims.exp) return null
  const lifetimeMs = claims.exp - claims.iat
  if (!(lifetimeMs >= LIFETIME_MIN_MS && lifetimeMs <= LIFETIME_MAX_MS)) return null
  return { token: body.pass, origin: want.origin, usableUntil: receivedAt + lifetimeMs * CALLER_PASS_REUSE_UNTIL }
}

/** `retry-after` in seconds, as a wait within bounds; null when there is none to read. */
const retryAfterMs = (response: Response): number | null => {
  const raw = response.headers.get('retry-after')?.trim() ?? ''
  if (!/^\d+$/.test(raw)) return null
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Number(raw) * 1000))
}

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text()
  if (text.length > BODY_MAX) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/** How long an answer that is not a pass keeps the registry from being asked again; 'backoff' for the doubling wait. */
function waitFor(response: Response): number | 'backoff' {
  const status = response.status
  if (status === 404) return NOT_OFFERED_MS
  if (status === 400 || status === 403) return REFUSED_MS
  if (status === 401) return UNAUTHENTICATED_MS
  if (status === 429 || status === 503) return retryAfterMs(response) ?? 'backoff'
  return 'backoff'
}

export function createCallerPasses(deps: CallerPassDeps): CallerPasses {
  const now = deps.now ?? Date.now
  const random = deps.random ?? Math.random
  let held = new Map<string, Held>()
  let waits = new Map<string, Wait>()
  let flights = new Map<string, Promise<string | null>>()
  /** Bumped by clear: an answer to an ask made before is not kept. */
  let generation = 0

  const usable = (node: string, origin: string): string | null => {
    const pass = held.get(node)
    return pass !== undefined && pass.origin === origin && now() < pass.usableUntil ? pass.token : null
  }

  const block = (node: string, ms: number, failures: number): void => {
    waits = new Map(waits).set(node, { until: now() + ms, failures })
  }

  const backoff = (node: string): void => {
    const failures = (waits.get(node)?.failures ?? 0) + 1
    const base = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1))
    // Jitter over the top half: a fleet of pages must not ask in one wave.
    block(node, Math.round(base / 2 + random() * (base / 2)), failures)
  }

  const take = async (node: string, origin: string, response: Response, at: number): Promise<string | null> => {
    if (response.status !== 201) {
      void response.body?.cancel().catch(() => undefined)
      const wait = waitFor(response)
      if (wait === 'backoff') backoff(node)
      else block(node, wait, 0)
      return null
    }
    const pass = readCallerPass(await readBody(response), { node, origin }, at)
    if (pass === null) {
      block(node, UNREADABLE_MS, 0)
      return null
    }
    held = new Map(held).set(node, pass)
    waits = without(waits, node)
    return pass.token
  }

  const mint = async (node: string, origin: string): Promise<string | null> => {
    const asked = generation
    try {
      const response = await deps.ask({ node, role: 'caller' })
      if (asked !== generation) return null
      // Signed out: nothing asked, and nothing to wait for.
      if (response === null) return null
      const token = await take(node, origin, response, now())
      return asked === generation ? token : null
    } catch {
      if (asked === generation) backoff(node)
      return null
    }
  }

  const get = (node: string, origin: string): Promise<string | null> => {
    const young = usable(node, origin)
    if (young !== null) return Promise.resolve(young)
    const flying = flights.get(node)
    if (flying !== undefined) return flying
    const wait = waits.get(node)
    if (wait !== undefined && now() < wait.until) return Promise.resolve(null)
    const flight = mint(node, origin).finally(() => {
      if (flights.get(node) === flight) flights = without(flights, node)
    })
    flights = new Map(flights).set(node, flight)
    return flight
  }

  const drop = (node: string, pass: string): void => {
    if (held.get(node)?.token === pass) held = without(held, node)
  }

  const clear = (): void => {
    generation += 1
    held = new Map()
    waits = new Map()
    flights = new Map()
  }

  return { get, drop, clear }
}
