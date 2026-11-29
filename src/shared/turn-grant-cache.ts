/**
 * TURN GRANTS, HELD PER RELAY NODE, ASKED FOR ON DEMAND (shared/turn-grant.ts).
 *
 *   reused          until 80% of the credential's ttl, from its arrival
 *   single flight   one ask per node however many knocks wait on it
 *   waits           429/503 by retry-after (the node hands out 10 a minute to
 *                   a device, 30 to an account); 404, a node that runs no TURN,
 *                   a quarter of an hour; 403 half an hour; anything else, no
 *                   pass and no answer double from 5 s to 5 min
 *
 * The ask is the caller's (main/rtc-turn.ts, path/rtc-turn.ts): it carries the
 * caller pass, and lets go of one the node refuses. Nothing here sees a pass,
 * and nothing here logs. Never throws: whatever goes wrong is no grant, and
 * the link is then exactly what it was without TURN.
 */
import { readTurnGrant, type TurnGrant } from './turn-grant'

export const TURN_RETRY_MIN_MS = 5_000
export const TURN_RETRY_MAX_MS = 5 * 60_000
export const TURN_NOT_OFFERED_MS = 15 * 60_000
export const TURN_REFUSED_MS = 30 * 60_000
/** A 200 that is not a grant. */
export const TURN_UNREADABLE_MS = 5 * 60_000
const RETRY_AFTER_MIN_MS = 1_000
const RETRY_AFTER_MAX_MS = 10 * 60_000
const BODY_MAX = 16 * 1024

/** The node's answer to one ask, or null when none could be made (no pass, no node). */
export type TurnAsk = () => Promise<Response | null>

export interface TurnGrantCacheDeps {
  readonly now?: () => number
  readonly random?: () => number
}

export interface TurnGrantCache {
  /** The grant held for this node while young; else one ask, unless a refusal still waits. */
  get(key: string, ask: TurnAsk): Promise<TurnGrant | null>
  /** How long this node is not asked for, from now; 0 when it may be. */
  waitMs(key: string): number
  clear(): void
}

interface Wait {
  readonly until: number
  readonly failures: number
}

const without = <V>(map: ReadonlyMap<string, V>, key: string): Map<string, V> => new Map([...map].filter(([at]) => at !== key))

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

/** How long a refusal waits; 'backoff' for the doubling wait. */
const waitFor = (response: Response): number | 'backoff' => {
  const status = response.status
  if (status === 404) return TURN_NOT_OFFERED_MS
  if (status === 403) return TURN_REFUSED_MS
  if (status === 429 || status === 503) return retryAfterMs(response) ?? 'backoff'
  return 'backoff'
}

export function createTurnGrantCache(deps: TurnGrantCacheDeps = {}): TurnGrantCache {
  const now = deps.now ?? Date.now
  const random = deps.random ?? Math.random
  let held = new Map<string, TurnGrant>()
  let waits = new Map<string, Wait>()
  let flights = new Map<string, Promise<TurnGrant | null>>()
  /** Bumped by clear: an answer to an ask made before is not kept. */
  let generation = 0

  const block = (key: string, ms: number, failures: number): void => {
    waits = new Map(waits).set(key, { until: now() + ms, failures })
  }
  const backoff = (key: string): void => {
    const failures = (waits.get(key)?.failures ?? 0) + 1
    const base = Math.min(TURN_RETRY_MAX_MS, TURN_RETRY_MIN_MS * 2 ** (failures - 1))
    // Jitter over the top half: a fleet must not ask in one wave.
    block(key, Math.round(base / 2 + random() * (base / 2)), failures)
  }

  const take = async (key: string, response: Response): Promise<TurnGrant | null> => {
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined)
      const wait = waitFor(response)
      if (wait === 'backoff') backoff(key)
      else block(key, wait, 0)
      return null
    }
    const grant = readTurnGrant(await readBody(response), now())
    if (grant === null) {
      block(key, TURN_UNREADABLE_MS, 0)
      return null
    }
    held = new Map(held).set(key, grant)
    waits = without(waits, key)
    return grant
  }

  const ask = async (key: string, asking: TurnAsk): Promise<TurnGrant | null> => {
    const asked = generation
    try {
      const response = await asking()
      if (asked !== generation) return null
      if (response === null) {
        backoff(key)
        return null
      }
      const grant = await take(key, response)
      return asked === generation ? grant : null
    } catch {
      if (asked === generation) backoff(key)
      return null
    }
  }

  const get = (key: string, asking: TurnAsk): Promise<TurnGrant | null> => {
    const young = held.get(key)
    if (young !== undefined && now() < young.reuseUntil) return Promise.resolve(young)
    const flying = flights.get(key)
    if (flying !== undefined) return flying
    const wait = waits.get(key)
    if (wait !== undefined && now() < wait.until) return Promise.resolve(null)
    const flight = ask(key, asking).finally(() => {
      if (flights.get(key) === flight) flights = without(flights, key)
    })
    flights = new Map(flights).set(key, flight)
    return flight
  }

  return {
    get,
    waitMs: (key) => Math.max(0, (waits.get(key)?.until ?? 0) - now()),
    clear: () => {
      generation += 1
      held = new Map()
      waits = new Map()
      flights = new Map()
    }
  }
}
