import { existsSync, readFileSync } from 'node:fs'
import { OPS_HISTORY_DAYS, opsUserKey, type OpsDaySpend } from '../../src/shared/ops'
import { writeAtomically } from './atomic-file'
import type { Log } from './log'

/**
 * THE DAYS THE LEDGER IS DONE WITH (owner 2026-12-20, the ops panel). The
 * ledger keeps today and yesterday, written whole on every reservation, so a
 * month in it would make every request write a month. A day it drops is
 * summed here instead — each user's credits and everyone's — and kept for
 * OPS_HISTORY_DAYS + 1 days. Written only when a day rolls out (once a day).
 * Users are kept by opsUserKey, never by name (src/shared/ops.ts says why).
 *
 * Unreadable: started empty and said once, never a stopped gateway — this is
 * a report, the ledger is the authority for the caps.
 */

interface HistoryFile {
  readonly version: 1
  readonly days: Readonly<Record<string, { readonly users: Readonly<Record<string, number>>; readonly global: number }>>
}

export interface LedgerHistory {
  /** Sums for days the ledger drops (keyed by username; kept by opsUserKey); a day already kept is replaced. */
  keep(days: readonly OpsDaySpend[]): void
  /** Kept days before `today`, newest first, at most OPS_HISTORY_DAYS. */
  before(today: string): readonly OpsDaySpend[]
  /** The oldest kept day, or null. */
  since(): string | null
}

const EMPTY: HistoryFile = { version: 1, days: {} }

function readHistory(file: string, log: Log): HistoryFile {
  if (!existsSync(file)) return EMPTY
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as HistoryFile
    if (parsed.version !== 1 || typeof parsed.days !== 'object' || parsed.days === null) throw new Error('not a history')
    return parsed
  } catch {
    log({ ev: 'history_unreadable', note: 'starting the ledger history empty' })
    return EMPTY
  }
}

/** One day's credits by opsUserKey; two names with one key (case) add up. */
export const byKey = (users: Readonly<Record<string, number>>): Record<string, number> =>
  Object.entries(users).reduce<Record<string, number>>((out, [name, credits]) => {
    const key = opsUserKey(name)
    return { ...out, [key]: (out[key] ?? 0) + credits }
  }, {})

const newestFirst = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0)

export function openLedgerHistory(file: string, log: Log): LedgerHistory {
  let history = readHistory(file, log)
  return {
    keep: (days) => {
      if (days.length === 0) return
      const merged = { ...history.days, ...Object.fromEntries(days.map((d) => [d.day, { users: byKey(d.users), global: d.global }])) }
      const kept = Object.keys(merged).sort(newestFirst).slice(0, OPS_HISTORY_DAYS + 1)
      const next: HistoryFile = { version: 1, days: Object.fromEntries(kept.map((key) => [key, merged[key]])) }
      try {
        writeAtomically(file, `${JSON.stringify(next)}\n`)
      } catch {
        log({ ev: 'history_write_failed', note: 'kept in memory' })
      }
      history = next
    },
    before: (today) =>
      Object.keys(history.days)
        .filter((key) => key < today)
        .sort(newestFirst)
        .slice(0, OPS_HISTORY_DAYS)
        .map((day) => ({ day, ...history.days[day] })),
    since: () => Object.keys(history.days).sort()[0] ?? null
  }
}
