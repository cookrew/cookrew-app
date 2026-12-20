/**
 * THE OPERATOR'S READ OF MODEL SPEND (owner 2026-12-20): the registry's ops
 * panel (registry ops-page) asks the model gateway for each user's credits.
 *
 * HOW THE GATEWAY KNOWS IT IS THE OPERATOR, with no shared secret: the
 * registry mints an OPS PASS — the same two-part token and the same Ed25519
 * key as a model pass (MODEL_KEYS_PATH publishes it), with its own scope and
 * audience and a two-minute life — only for a signed-in session of its own
 * ops owner, and sends it as `Authorization: Bearer`, never in a URL. The
 * gateway checks the signature offline and that `sub` is the operator named in
 * ITS OWN settings (COOKREW_GATEWAY_OPS_OWNER). A pass for anyone else, or
 * with no operator named, opens nothing. A model pass is not an ops pass (other
 * scope, other claims), nor the other way round.
 */

import { createHash } from 'node:crypto'

export const OPS_PASS_SCOPE = 'ops'
export const OPS_PASS_AUDIENCE = 'cookrew-models-ops'
export const OPS_PASS_TTL_MS = 2 * 60 * 1000

export interface OpsPassClaims {
  readonly scope: typeof OPS_PASS_SCOPE
  readonly aud: typeof OPS_PASS_AUDIENCE
  /** The operator's username. */
  readonly sub: string
  readonly jti: string
  /** Whole seconds, as on a model pass. */
  readonly iat: number
  readonly exp: number
  readonly kid: string
}

/** GET <MODELS_ORIGIN>/cookrew/ops/usage with an ops pass as bearer. */
export const OPS_USAGE_PATH = '/cookrew/ops/usage'
/** How many days of history the gateway keeps and answers. */
export const OPS_HISTORY_DAYS = 30

export interface OpsDaySpend {
  /** The upstream's calendar day (its reset clock), YYYY-MM-DD. */
  readonly day: string
  /** Credits per username that day (today), or per opsUserKey (history). */
  readonly users: Readonly<Record<string, number>>
  readonly global: number
}

/**
 * WHAT HISTORY IS KEPT UNDER (security review L3): not the username, its
 * digest — exactly the registry's digest of a deleted name (v2-accounts.ts ·
 * retiredDigest), which the registry already keeps for good so the name stays
 * taken. A deleted user's past spend therefore says nothing the registry does
 * not already hold, and no name is in the history file. The registry joins a
 * live account by computing the same digest.
 */
export const opsUserKey = (username: string): string =>
  createHash('sha256').update(`cookrew-retired:${username.trim().toLowerCase()}`).digest('hex')

export interface OpsUsage {
  /** Keyed by username: the ledger's own day. */
  readonly today: OpsDaySpend
  /** Up to OPS_HISTORY_DAYS days before today, newest first, keyed by opsUserKey. Only days the gateway has kept. */
  readonly history: readonly OpsDaySpend[]
  readonly userDailyCredit: number
  readonly globalDailyCredit: number
  /** 1 CNY in credits: a credit is priced at the gateway's list prices, so credits / this is the upstream cost. */
  readonly creditsPerCny: number
  /** The first day the gateway's history holds (null when none yet): 30-day sums before then are partial. */
  readonly historySince: string | null
}
