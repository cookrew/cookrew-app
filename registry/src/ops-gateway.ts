import { OPS_USAGE_PATH, type OpsDaySpend, type OpsUsage } from '../../src/shared/ops'

/**
 * THE MODEL GATEWAY'S SIDE OF THE PANEL: GET <origin>/cookrew/ops/usage with
 * an ops pass as bearer (src/shared/ops.ts). Asked by the registry server, so
 * the pass never reaches a browser. Any failure — the gateway down, slow, a
 * refusal, an answer of the wrong shape — is null, and the page says spend is
 * unavailable rather than failing.
 */

export const OPS_GATEWAY_TIMEOUT_MS = 5_000

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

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

export async function fetchOpsUsage(origin: string, pass: string, fetcher: FetchLike = fetch as unknown as FetchLike): Promise<OpsUsage | null> {
  try {
    const answer = await fetcher(`${origin}${OPS_USAGE_PATH}`, {
      headers: { authorization: `Bearer ${pass}`, accept: 'application/json' },
      signal: AbortSignal.timeout(OPS_GATEWAY_TIMEOUT_MS)
    })
    return answer.ok ? readOpsUsage(await answer.json()) : null
  } catch {
    return null
  }
}
