import { appendFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CREDITS_PER_CNY } from '../../src/shared/cloud'
import { OPS_HISTORY_DAYS, OPS_USAGE_PATH, OPS_USERS_MAX, type OpsDaySpend, type OpsUsage } from '../../src/shared/ops'
import { createByteBudget } from './admission'
import { passesIn } from './auth'
import { readBody } from './body'
import type { KeyRing } from './keys'
import type { Ledger } from './ledger'
import type { LedgerHistory } from './ledger-history'
import type { Log } from './log'
import { verifyOpsPass } from './pass'
import { sendJson, sendRefusal } from './respond'

/**
 * POST /cookrew/ops/usage {users: [...]} — the named users' credits today and
 * for the last 30 days, for the operator (src/shared/ops.ts says how the
 * gateway knows it is the operator, and why it is asked by name). For anyone
 * else the route is not here: the request goes on to the ordinary door
 * (server.ts), which answers it as any other path (a 401 with no pass, a 404
 * with a model pass), so the route cannot be told apart from no route
 * (security review L1). The body is read only once the operator is known.
 *
 * The names are used in memory for this answer and nowhere else: not in the
 * audit line, the request log or any file. Each answered read appends one
 * line to ops-audit.log in the state dir (when, which operator, which route).
 */

/** OPS_USERS_MAX names of at most 32 characters, quoted and comma-separated, with room. */
export const OPS_BODY_MAX = 256 * 1024
const USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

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

/** The named users' today, the books' other days, then the history, one entry a day, newest first. */
export function opsUsage(deps: Pick<OpsDeps, 'ledger' | 'history' | 'userDailyCredit' | 'globalDailyCredit'>, usernames: readonly string[]): OpsUsage {
  const only = (day: OpsDaySpend): OpsDaySpend => ({
    ...day,
    users: Object.fromEntries(usernames.flatMap((name) => (day.users[name] === undefined ? [] : [[name, day.users[name]]])))
  })
  const report = deps.ledger.report()
  const today = only(report.today)
  const kept = report.kept.map(only)
  const older = (deps.history?.before(today.day, usernames) ?? []).filter((d) => !kept.some((k) => k.day === d.day))
  const history: OpsDaySpend[] = [...kept, ...older].sort((x, y) => (x.day < y.day ? 1 : -1)).slice(0, OPS_HISTORY_DAYS)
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

/** `{users: [...]}`: at most OPS_USERS_MAX distinct usernames, nothing else; null for anything else. */
export function readOpsRequest(body: Buffer): readonly string[] | null {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    const fields = Object.keys(value)
    const users = (value as { users?: unknown }).users
    if (fields.length !== 1 || !Array.isArray(users) || users.length > OPS_USERS_MAX) return null
    if (!users.every((name): name is string => typeof name === 'string' && USERNAME.test(name))) return null
    return [...new Set(users)]
  } catch {
    return null
  }
}

/** The operator's username when this request carries a good ops pass for them, else null. */
export const opsOperator = (deps: OpsDeps, req: IncomingMessage): Promise<string | null> => operator(deps, req, (deps.now ?? Date.now)())

export async function answerOps(deps: OpsDeps, who: string, req: IncomingMessage, res: ServerResponse): Promise<{ status: number; user?: string; code?: string }> {
  const now = (deps.now ?? Date.now)()
  if (req.method !== 'POST') return { status: sendRefusal(res, 'plain', 'method_not_allowed', { headers: { allow: 'POST' } }), user: who, code: 'method_not_allowed' }
  const read = await readBody(req, OPS_BODY_MAX, createByteBudget(OPS_BODY_MAX))
  if (!read.ok) return { status: sendRefusal(res, 'plain', read.reason === 'too_large' ? 'request_too_large' : 'invalid_request'), user: who, code: read.reason }
  const usernames = readOpsRequest(read.body)
  if (usernames === null) return { status: sendRefusal(res, 'plain', 'invalid_request'), user: who, code: 'invalid_request' }
  try {
    appendFileSync(deps.auditFile, `${JSON.stringify({ at: now, by: who, route: OPS_USAGE_PATH })}\n`, { mode: 0o600 })
  } catch {
    deps.log({ ev: 'ops_audit_write_failed' })
  }
  sendJson(res, 200, opsUsage(deps, usernames), { 'cache-control': 'private, no-store' })
  return { status: 200, user: who }
}
