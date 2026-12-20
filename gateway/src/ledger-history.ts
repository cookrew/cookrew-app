import { existsSync, readFileSync } from 'node:fs'
import { OPS_HISTORY_DAYS, type OpsDaySpend } from '../../src/shared/ops'
import { writeAtomically } from './atomic-file'
import type { Log } from './log'
import type { HistoryKeyer } from './ops-history-key'

/**
 * THE DAYS THE LEDGER IS DONE WITH (owner 2026-12-20, the ops panel). The
 * ledger keeps today and yesterday, written whole on every reservation, so a
 * month in it would make every request write a month. A day it drops is
 * summed here instead — each user's credits and everyone's — and kept for
 * OPS_HISTORY_DAYS + 1 days. Written only when a day rolls out (once a day).
 *
 * NO NAME IS KEPT (security review L3): a user's credits are filed under
 * HMAC(the gateway's own key, username) (ops-history-key.ts), and read back
 * only for names a caller brings (`before`). Version 2; a version-1 file (keys
 * a name could be guessed from) or one kept under another key is dropped.
 *
 * Unreadable: started empty and said once, never a stopped gateway — this is
 * a report, the ledger is the authority for the caps.
 */

interface KeptDay {
  readonly users: Readonly<Record<string, number>>
  readonly global: number
}

interface HistoryFile {
  readonly version: 2
  readonly keyId: string
  readonly days: Readonly<Record<string, KeptDay>>
}

export interface LedgerHistory {
  /** Sums for days the ledger drops, keyed by username; filed by key. A day already kept is replaced. */
  keep(days: readonly OpsDaySpend[]): void
  /** Kept days before `today`, newest first, at most OPS_HISTORY_DAYS, with only these users, by username. */
  before(today: string, usernames: readonly string[]): readonly OpsDaySpend[]
  /** The oldest kept day, or null. */
  since(): string | null
}

function readHistory(file: string, keyId: string, log: Log): HistoryFile {
  const empty: HistoryFile = { version: 2, keyId, days: {} }
  if (!existsSync(file)) return empty
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<HistoryFile> & { version?: unknown }
    if (typeof parsed.days !== 'object' || parsed.days === null) throw new Error('not a history')
    if (parsed.version !== 2 || parsed.keyId !== keyId) {
      log({ ev: 'history_dropped', note: 'an older format or another key; starting the ledger history empty' })
      return empty
    }
    return { version: 2, keyId, days: parsed.days }
  } catch {
    log({ ev: 'history_unreadable', note: 'starting the ledger history empty' })
    return empty
  }
}

/** One day's credits filed by key; two spellings of one name (case) add up. */
const filed = (keyer: HistoryKeyer, users: Readonly<Record<string, number>>): Record<string, number> =>
  Object.entries(users).reduce<Record<string, number>>((out, [name, credits]) => {
    const key = keyer.keyOf(name)
    return { ...out, [key]: (out[key] ?? 0) + credits }
  }, {})

const newestFirst = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0)

export function openLedgerHistory(file: string, keyer: HistoryKeyer, log: Log): LedgerHistory {
  let history = readHistory(file, keyer.keyId, log)
  return {
    keep: (days) => {
      if (days.length === 0) return
      const merged = { ...history.days, ...Object.fromEntries(days.map((d) => [d.day, { users: filed(keyer, d.users), global: d.global }])) }
      const kept = Object.keys(merged).sort(newestFirst).slice(0, OPS_HISTORY_DAYS + 1)
      const next: HistoryFile = { version: 2, keyId: keyer.keyId, days: Object.fromEntries(kept.map((key) => [key, merged[key]])) }
      try {
        writeAtomically(file, `${JSON.stringify(next)}\n`)
      } catch {
        log({ ev: 'history_write_failed', note: 'kept in memory' })
      }
      history = next
    },
    before: (today, usernames) => {
      // Computed for this read and dropped with it: the names are never kept or logged.
      const keys = usernames.map((name) => [name, keyer.keyOf(name)] as const)
      return Object.keys(history.days)
        .filter((key) => key < today)
        .sort(newestFirst)
        .slice(0, OPS_HISTORY_DAYS)
        .map((day) => {
          const kept = history.days[day]
          const users = Object.fromEntries(keys.flatMap(([name, key]) => (kept.users[key] === undefined ? [] : [[name, kept.users[key]]])))
          return { day, users, global: kept.global }
        })
    },
    since: () => Object.keys(history.days).sort()[0] ?? null
  }
}
