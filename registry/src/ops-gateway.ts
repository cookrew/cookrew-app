import { OPS_USAGE_PATH, OPS_USERS_MAX, type OpsDaySpend, type OpsUsage, type OpsUsageRequest } from '../../src/shared/ops'

/**
 * THE MODEL GATEWAY'S SIDE OF THE PANEL: POST <origin>/cookrew/ops/usage with
 * an ops pass as bearer and the usernames wanted (src/shared/ops.ts). Asked by the registry server, so
 * the pass never reaches a browser. Any failure — the gateway down, slow, a
 * refusal, an answer of the wrong shape — is null, and the page says spend is
 * unavailable rather than failing.
 */

export const OPS_GATEWAY_TIMEOUT_MS = 5_000

export type FetchLike = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'error' }
) => Promise<{ ok: boolean; json(): Promise<unknown> }>

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * THE GATEWAY'S ORIGIN, as a flag names it (security review L2): https only,
 * since the request carries an ops pass; plain http to loopback only in --dev.
 * 'off' or empty is no gateway. Anything else is an error for the boot to refuse.
 */
export function readModelsOrigin(text: string, dev: boolean): { ok: true; origin: string | null } | { ok: false } {
  const value = text.trim()
  if (value === '' || value === 'off') return { ok: true, origin: null }
  try {
    const url = new URL(value)
    const plain = url.protocol === 'http:' && dev && LOOPBACK.has(url.hostname)
    if ((url.protocol !== 'https:' && !plain) || url.pathname !== '/' || url.search !== '' || url.username !== '' || url.password !== '') return { ok: false }
    return { ok: true, origin: url.origin }
  } catch {
    return { ok: false }
  }
}

const isCounts = (value: unknown): value is Record<string, number> =>
  typeof value === 'object' && value !== null && Object.values(value).every((n) => typeof n === 'number' && Number.isFinite(n))

const isDay = (value: unknown): value is OpsDaySpend => {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.day === 'string' && typeof v.global === 'number' && isCounts(v.users)
}

export function readOpsUsage(value: unknown): OpsUsage | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (!isDay(v.today) || !Array.isArray(v.history) || !v.history.every(isDay)) return null
  if (typeof v.userDailyCredit !== 'number' || typeof v.globalDailyCredit !== 'number' || typeof v.creditsPerCny !== 'number' || v.creditsPerCny <= 0) return null
  if (v.historySince !== null && typeof v.historySince !== 'string') return null
  return value as OpsUsage
}

/** The first OPS_USERS_MAX of `usernames`, as the gateway takes them. */
export async function fetchOpsUsage(origin: string, pass: string, usernames: readonly string[], fetcher: FetchLike = fetch as unknown as FetchLike): Promise<OpsUsage | null> {
  const request: OpsUsageRequest = { users: usernames.slice(0, OPS_USERS_MAX) }
  try {
    const answer = await fetcher(`${origin}${OPS_USAGE_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${pass}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(OPS_GATEWAY_TIMEOUT_MS),
      // Never followed: the pass is for this origin alone (security review L2).
      redirect: 'error'
    })
    return answer.ok ? readOpsUsage(await answer.json()) : null
  } catch {
    return null
  }
}
