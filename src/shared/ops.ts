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

/** POST <MODELS_ORIGIN>/cookrew/ops/usage with an ops pass as bearer and an OpsUsageRequest body. */
export const OPS_USAGE_PATH = '/cookrew/ops/usage'
/** How many days of history the gateway keeps and answers. */
export const OPS_HISTORY_DAYS = 30

export interface OpsDaySpend {
  /** The upstream's calendar day (its reset clock), YYYY-MM-DD. */
  readonly day: string
  /** Credits per username that day: only the usernames the request named. */
  readonly users: Readonly<Record<string, number>>
  readonly global: number
}

/**
 * THE OPS READ IS A POST of the usernames the registry wants (security review
 * L3): the gateway keeps past days under an HMAC of each name with a key only
 * it holds (gateway ops-history-key.ts), so it cannot list them by itself; it
 * answers the names it is asked for. At most OPS_USERS_MAX names, each a
 * username as a model pass may name it. The list is used in memory only.
 */
export interface OpsUsageRequest {
  readonly users: readonly string[]
}
export const OPS_USERS_MAX = 5_000

export interface OpsUsage {
  readonly today: OpsDaySpend
  /** Up to OPS_HISTORY_DAYS days before today, newest first. Only days the gateway has kept. */
  readonly history: readonly OpsDaySpend[]
  readonly userDailyCredit: number
  readonly globalDailyCredit: number
  /** 1 CNY in credits: a credit is priced at the gateway's list prices, so credits / this is the upstream cost. */
  readonly creditsPerCny: number
  /** The first day the gateway's history holds (null when none yet): 30-day sums before then are partial. */
  readonly historySince: string | null
}
