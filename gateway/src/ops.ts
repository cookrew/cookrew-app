import { appendFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CREDITS_PER_CNY } from '../../src/shared/cloud'
import { OPS_HISTORY_DAYS, OPS_USAGE_PATH, type OpsDaySpend, type OpsUsage } from '../../src/shared/ops'
import { passesIn } from './auth'
import type { KeyRing } from './keys'
import type { Ledger } from './ledger'
import { byKey, type LedgerHistory } from './ledger-history'
import type { Log } from './log'
import { verifyOpsPass } from './pass'
import { sendJson, sendRefusal } from './respond'

/**
 * GET /cookrew/ops/usage — every user's credits today and for the last 30
 * days, for the operator (src/shared/ops.ts says how the gateway knows it is
 * the operator). For anyone else the route is not here: the request goes on to
 * the ordinary door (server.ts), which answers it as any other path (a 401
 * with no pass, a 404 with a model pass), so the route cannot be told apart
 * from no route (security review L1).
 *
 * Each answered read appends one line to ops-audit.log in the state dir (when,
 * which operator, which route); nothing of the answer. Append-only.
 */

export interface OpsDeps {
  readonly owner: string
  readonly ring: KeyRing
  readonly ledger: Ledger
  readonly history: LedgerHistory | null
  readonly userDailyCredit: number
  readonly globalDailyCredit: number
  readonly auditFile: string
  readonly log: Log
  readonly now?: () => number
}

export const isOpsPath = (pathname: string): boolean => pathname === OPS_USAGE_PATH

async function operator(deps: OpsDeps, req: IncomingMessage, now: number): Promise<string | null> {
  if (deps.owner === '') return null
  const passes = passesIn(req.headers)
  if (passes.length !== 1) return null
  const keys = await deps.ring.current()
  if (keys === null) return null
  const first = verifyOpsPass(passes[0], keys, now)
  // A key the ring does not hold yet (a rotation): asked for again, throttled, as for a model pass (auth.ts).
  const again = !first.ok && first.unknownKey === true ? await deps.ring.refetch() : null
  const verdict = again === null || again === keys ? first : verifyOpsPass(passes[0], again, now)
  return verdict.ok && verdict.claims.sub === deps.owner ? verdict.claims.sub : null
}

/** Today from the books, then the books' other days, then the history, one entry a day, newest first. */
export function opsUsage(deps: Pick<OpsDeps, 'ledger' | 'history' | 'userDailyCredit' | 'globalDailyCredit'>): OpsUsage {
  const report = deps.ledger.report()
  const { today } = report
  // The books' other days (yesterday) go out keyed as history is: no name for a past day leaves the gateway.
  const kept = report.kept.map((day) => ({ ...day, users: byKey(day.users) }))
  const older = (deps.history?.before(today.day) ?? []).filter((d) => !kept.some((k) => k.day === d.day))
  const history: OpsDaySpend[] = [...kept, ...older].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, OPS_HISTORY_DAYS)
  const since = [deps.history?.since() ?? null, ...kept.map((k) => k.day)].filter((d): d is string => d !== null).sort()[0] ?? null
  return {
    today,
    history,
    userDailyCredit: deps.userDailyCredit,
    globalDailyCredit: deps.globalDailyCredit,
    creditsPerCny: CREDITS_PER_CNY,
    historySince: since
  }
}

/** The operator's username when this request carries a good ops pass for them, else null. */
export const opsOperator = (deps: OpsDeps, req: IncomingMessage): Promise<string | null> => operator(deps, req, (deps.now ?? Date.now)())

export function answerOps(deps: OpsDeps, who: string, req: IncomingMessage, res: ServerResponse): { status: number; user?: string; code?: string } {
  const now = (deps.now ?? Date.now)()
  if (req.method !== 'GET') return { status: sendRefusal(res, 'plain', 'method_not_allowed', { headers: { allow: 'GET' } }), user: who, code: 'method_not_allowed' }
  try {
    appendFileSync(deps.auditFile, `${JSON.stringify({ at: now, by: who, route: OPS_USAGE_PATH })}\n`, { mode: 0o600 })
  } catch {
    deps.log({ ev: 'ops_audit_write_failed' })
  }
  sendJson(res, 200, opsUsage(deps), { 'cache-control': 'private, no-store' })
  return { status: 200, user: who }
}
