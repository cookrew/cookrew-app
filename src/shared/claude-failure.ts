/**
 * WHY A CLAUDE TURN FAILED, read once from the record Claude Code writes when
 * it gives up on a model error, never from its words: the sentence is made for
 * a person and changes with the service behind it. Every view gets the kind
 * and says it its own way.
 *
 * CLAUDE ONLY. Pi's error is read in trace-blocks.ts; a Codex turn that ends
 * on an error is not told from a finished one anywhere yet.
 */

export type TurnFailureKind =
  /** The conversation no longer fits, and shortening it failed. */
  | 'too-long'
  /** Claude is signed out on this machine. */
  | 'signed-out'
  /** The service would not take the request (a 4xx that is none of the others). */
  | 'refused'
  /** The account's usage limit; `resetsAt` when Claude knew it. */
  | 'limit'
  /** Too many requests just now. */
  | 'busy'
  /** The service failed on its side. */
  | 'service'
  /** It could not be reached, or the line went quiet. */
  | 'connection'
  /** The record does not say: the views read its first line, as for a harness with no record. */
  | 'unknown'

export interface TurnFailure {
  kind: TurnFailureKind
  /** When a usage limit resets, epoch ms. */
  resetsAt?: number
}

/** What a session record carries of a model error. */
export interface ModelErrorEntry {
  readonly type?: string
  readonly isApiErrorMessage?: boolean
  readonly error?: unknown
  readonly apiError?: unknown
  readonly apiErrorStatus?: unknown
  readonly apiErrorParams?: unknown
  readonly quotaLimits?: unknown
  readonly message?: { readonly stop_reason?: string | null }
}

/**
 * Did this record end the turn? One whose stop_reason is `tool_use` is a cut
 * Claude goes on from by itself (30 days of sessions, 2.1.275 to 2.1.353: all
 * 8 of those went on, none of the 43 with `stop_sequence` did).
 */
export function endedOnModelError(entry: ModelErrorEntry): boolean {
  return entry.type === 'assistant' && entry.isApiErrorMessage === true && entry.message?.stop_reason !== 'tool_use'
}

const CONNECTION = new Set<unknown>(['connection_failed', 'stream_idle_timeout', 'computer_slept'])
const LIMIT = new Set<unknown>(['usage_limit_reached', 'model_requires_usage_credits'])

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})

/** Epoch seconds or milliseconds as milliseconds; undefined for anything else. */
function epochMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.round(value > 1e12 ? value : value * 1000)
}

/** The failure a record names. */
export function modelFailureOf(entry: ModelErrorEntry): TurnFailure {
  const { error, apiError } = entry
  const status = typeof entry.apiErrorStatus === 'number' ? entry.apiErrorStatus : 0
  if (record(entry.apiErrorParams).context_full !== undefined) return { kind: 'too-long' }
  const quota = record(entry.quotaLimits)
  if (LIMIT.has(apiError) || quota.status === 'rejected') {
    const resetsAt = epochMs(quota.resetsAt)
    return { kind: 'limit', ...(resetsAt !== undefined ? { resetsAt } : {}) }
  }
  if (status === 429 || error === 'rate_limit') return { kind: 'busy' }
  // A 403 is a refusal whatever its error word: signing in again changes nothing there.
  if (status === 401 || (error === 'authentication_failed' && status !== 403)) return { kind: 'signed-out' }
  if (CONNECTION.has(apiError)) return { kind: 'connection' }
  if (status >= 500 || error === 'server_error') return { kind: 'service' }
  if (status >= 400) return { kind: 'refused' }
  return { kind: 'unknown' }
}
