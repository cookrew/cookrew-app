import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { privateDir, writeAtomically } from './atomic-file'
import { silentLog, type Log } from './log'
import { periodStart } from './reset'
import type { OpsDaySpend } from '../../src/shared/ops'
import type { LedgerHistory } from './ledger-history'

/**
 * THE GATEWAY'S OWN BOOKS: the authority for BOTH daily caps. One 0600 JSON
 * file, written whole (atomic-file.ts) on every reservation and settlement,
 * keyed by day (the upstream's reset clock) and username:
 *
 *   reserved   a request's worst case, held from before it goes upstream
 *              until it is settled
 *   settled    what finished requests cost, from their usage
 *   floors     what the upstream itself reports a user (and everyone) spent
 *              today: they only ever RAISE the count (cross-check.ts)
 *
 * A request is admitted only if its user's spend + reservations + this stays
 * within the user cap AND everyone's within the global cap. A reservation
 * this process did not make (it was running when the gateway stopped) is
 * settled at its full amount once it is STALE_MS old. A write that fails
 * admits nothing: the reservation is taken back and refused. A file that
 * cannot be read stops the gateway rather than forget the day's spend.
 */

export const STALE_MS = 15 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

interface Held {
  readonly user: string
  readonly credits: number
  readonly at: number
}

interface Day {
  readonly settled: Readonly<Record<string, number>>
  readonly reserved: Readonly<Record<string, Held>>
  readonly floors: Readonly<Record<string, number>>
  readonly globalFloor: number
}

interface Books {
  readonly version: 1
  readonly days: Readonly<Record<string, Day>>
}

export type Reserve = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly code: 'user_daily_limit' | 'global_daily_limit' | 'unwritable' }

export interface Ledger {
  reserve(user: string, credits: number): Reserve
  settle(id: string, credits: number): void
  /** Today's count for a user: settled (raised by the upstream's report) plus reserved. */
  spent(user: string): number
  /** Today's count for everyone. */
  global(): number
  paused(): boolean
  /** What the upstream reports for today, per user and in all: raises, never lowers. */
  observe(perUser: ReadonlyMap<string, number>, total: number): void
  /** Settle reservations left by an earlier process once they are STALE_MS old. */
  sweep(): void
  /** Today's spend per user and in all (reservations counted), and the other days still in the books, newest first. */
  report(): { readonly today: OpsDaySpend; readonly kept: readonly OpsDaySpend[] }
}

export interface LedgerOptions {
  readonly file: string
  readonly userCap: number
  readonly globalCap: number
  readonly utcOffsetHours: number
  readonly resetHour: number
  readonly now?: () => number
  readonly log?: Log
  /** Where days the books drop are summed (ledger-history.ts); none keeps no history. */
  readonly history?: LedgerHistory
}

const EMPTY_DAY: Day = { settled: {}, reserved: {}, floors: {}, globalFloor: 0 }

/** The upstream's day `at` falls in, as its calendar date on the reset clock. */
export const dayKey = (at: number, utcOffsetHours: number, resetHour: number): string =>
  new Date(periodStart(at, utcOffsetHours, resetHour) + (utcOffsetHours - resetHour) * HOUR_MS).toISOString().slice(0, 10)

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

function readBooks(file: string): Books {
  if (!existsSync(file)) return { version: 1, days: {} }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Books
    if (parsed.version !== 1 || typeof parsed.days !== 'object' || parsed.days === null) throw new Error('not a ledger')
    return parsed
  } catch (error) {
    throw new Error(`cannot read the ledger ${file}: ${error instanceof Error ? error.name : 'unknown error'}; fix or move it aside`)
  }
}

const userCount = (day: Day, user: string): number =>
  Math.max(day.settled[user] ?? 0, day.floors[user] ?? 0) + sum(Object.values(day.reserved).filter((held) => held.user === user).map((held) => held.credits))

const globalCount = (day: Day): number => {
  const users = new Set([...Object.keys(day.settled), ...Object.keys(day.floors)])
  const settled = sum([...users].map((user) => Math.max(day.settled[user] ?? 0, day.floors[user] ?? 0)))
  return Math.max(settled, day.globalFloor) + sum(Object.values(day.reserved).map((held) => held.credits))
}

/** A finished day's sums: settled raised by the upstream's floors, reservations not counted. */
const spendOf = (key: string, day: Day): OpsDaySpend => {
  const users = [...new Set([...Object.keys(day.settled), ...Object.keys(day.floors)])]
  const perUser = Object.fromEntries(users.map((user) => [user, Math.max(day.settled[user] ?? 0, day.floors[user] ?? 0)]))
  return { day: key, users: perUser, global: Math.max(sum(Object.values(perUser)), day.globalFloor) }
}

export function openLedger(options: LedgerOptions): Ledger {
  const now = options.now ?? Date.now
  const log = options.log ?? silentLog
  privateDir(path.dirname(options.file))
  let books = readBooks(options.file)
  /** Reservations an earlier process made: only these are ever swept. */
  const orphans = new Set(Object.values(books.days).flatMap((day) => Object.keys(day.reserved)))

  const today = (): string => dayKey(now(), options.utcOffsetHours, options.resetHour)
  const dayOf = (key: string): Day => books.days[key] ?? EMPTY_DAY
  /** Today and yesterday are kept; anything older is done with. */
  const pruned = (next: Books): Books => {
    const keep = new Set([today(), dayKey(now() - 24 * HOUR_MS, options.utcOffsetHours, options.resetHour)])
    return { version: 1, days: Object.fromEntries(Object.entries(next.days).filter(([key, day]) => keep.has(key) || Object.keys(day.reserved).length > 0)) }
  }

  /** Write the next books; true when they are on disk. Kept in memory either way unless `rollback`. */
  const commit = (next: Books, rollback: boolean): boolean => {
    const kept = pruned(next)
    const dropped = Object.keys(books.days).filter((key) => kept.days[key] === undefined && next.days[key] !== undefined)
    options.history?.keep(dropped.map((key) => spendOf(key, next.days[key])))
    try {
      writeAtomically(options.file, `${JSON.stringify(kept)}\n`)
      books = kept
      return true
    } catch {
      log({ ev: 'ledger_write_failed', note: rollback ? 'nothing is admitted until the ledger can be written' : 'kept in memory; written with the next change' })
      if (!rollback) books = kept
      return false
    }
  }

  const withDay = (from: Books, key: string, change: (day: Day) => Day): Books => ({
    version: 1,
    days: { ...from.days, [key]: change(from.days[key] ?? EMPTY_DAY) }
  })

  const settleIn = (from: Books, key: string, id: string, credits: number): Books =>
    withDay(from, key, (day) => {
      const held = day.reserved[id]
      if (held === undefined) return day
      const { [id]: _done, ...reserved } = day.reserved
      return { ...day, reserved, settled: { ...day.settled, [held.user]: (day.settled[held.user] ?? 0) + credits } }
    })

  const sweep = (): void => {
    const at = now()
    const stale = Object.entries(books.days).flatMap(([key, day]) =>
      Object.entries(day.reserved)
        .filter(([id, held]) => orphans.has(id) && at - held.at >= STALE_MS)
        .map(([id, held]) => ({ key, id, held }))
    )
    if (stale.length === 0) return
    const next = stale.reduce<Books>((current, one) => settleIn(current, one.key, one.id, one.held.credits), books)
    stale.forEach((one) => orphans.delete(one.id))
    commit(next, false)
    log({ ev: 'ledger_swept', count: stale.length, credits: sum(stale.map((one) => one.held.credits)) })
  }

  sweep()

  return {
    reserve: (user, credits) => {
      const key = today()
      const day = dayOf(key)
      if (userCount(day, user) + credits > options.userCap) return { ok: false, code: 'user_daily_limit' }
      if (globalCount(day) + credits > options.globalCap) return { ok: false, code: 'global_daily_limit' }
      const id = randomUUID()
      const next = withDay(books, key, (one) => ({ ...one, reserved: { ...one.reserved, [id]: { user, credits, at: now() } } }))
      return commit(next, true) ? { ok: true, id } : { ok: false, code: 'unwritable' }
    },
    settle: (id, credits) => {
      const key = Object.keys(books.days).find((one) => books.days[one].reserved[id] !== undefined)
      if (key === undefined || !isCount(credits)) return
      orphans.delete(id)
      commit(settleIn(books, key, id, Math.ceil(credits)), false)
    },
    spent: (user) => userCount(dayOf(today()), user),
    global: () => globalCount(dayOf(today())),
    paused: () => globalCount(dayOf(today())) >= options.globalCap,
    observe: (perUser, total) => {
      const key = today()
      const day = dayOf(key)
      const raised = [...perUser].filter(([user, credits]) => isCount(credits) && credits > (day.floors[user] ?? 0))
      const globalRaised = isCount(total) && total > day.globalFloor
      if (raised.length === 0 && !globalRaised) return
      for (const [user, credits] of raised) {
        if (credits > (day.settled[user] ?? 0)) log({ ev: 'ledger_drift', user, credits: credits - (day.settled[user] ?? 0), note: 'the upstream reports more than the ledger settled' })
      }
      commit(
        withDay(books, key, (one) => ({
          ...one,
          floors: { ...one.floors, ...Object.fromEntries(raised) },
          globalFloor: globalRaised ? total : one.globalFloor
        })),
        false
      )
    },
    sweep,
    report: () => {
      const key = today()
      const day = dayOf(key)
      const users = [...new Set([...Object.keys(day.settled), ...Object.keys(day.floors), ...Object.values(day.reserved).map((held) => held.user)])]
      return {
        today: { day: key, users: Object.fromEntries(users.map((user) => [user, userCount(day, user)])), global: globalCount(day) },
        kept: Object.keys(books.days)
          .filter((one) => one !== key)
          .sort()
          .reverse()
          .map((one) => spendOf(one, books.days[one]))
      }
    }
  }
}
