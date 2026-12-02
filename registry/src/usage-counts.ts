import { mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { dayOf, isFunnelDay, isFunnelVersion, isOsFamily, type OsFamily } from '../../src/shared/funnel-events'
import {
  USAGE_EVENTS,
  isUsageCount,
  isUsageEvent,
  isUsageShell,
  type UsageEvent,
  type UsagePayload,
  type UsageShell
} from '../../src/shared/usage-events'

/**
 * THE USAGE COUNTS — daily sums per (event, OS family, version, shell), and
 * nothing that could name an install. The install id is validated on the way
 * in and dropped here, as the funnel's is (funnel-counts.ts), and the limiter
 * in front works on the same keyed digest.
 */

export const USAGE_KEEP_DAYS = 400
/** Distinct cells a day may hold: a stranger cannot grow the file by inventing versions. */
const MAX_CELLS = 2_000
/** Sum a cell may reach in a day; past it, a loop or a forger, and nothing worth counting. */
const CELL_MAX = 10_000_000
const FLUSH_MS = 10_000
const DAY_MS = 86_400_000
const ACCEPT_DAYS_BACK = 30

type Day = Readonly<Record<string, number>>

export interface UsageRow {
  readonly day: string
  readonly event: UsageEvent
  readonly osFamily: OsFamily
  readonly appVersion: string
  readonly shell: UsageShell
  readonly count: number
}

export interface UsageTotals {
  readonly totals: Readonly<Record<UsageEvent, number>>
  /** How many install-days reported, per day: the denominator for "per active install". */
  readonly reporters: Readonly<Record<string, number>>
  readonly days: readonly UsageRow[]
}

const REPORTERS = '#reporters'

const cellOf = (event: UsageEvent, payload: UsagePayload): string =>
  `${event}|${payload.osFamily}|${payload.appVersion}|${payload.shell}`

const readCell = (cell: string): Omit<UsageRow, 'day' | 'count'> | null => {
  const [event, osFamily, appVersion, shell, ...rest] = cell.split('|')
  if (rest.length > 0 || !isUsageEvent(event) || !isOsFamily(osFamily) || !isFunnelVersion(appVersion) || !isUsageShell(shell)) return null
  return { event, osFamily, appVersion, shell }
}

const readDay = (value: unknown): Day => {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      ([cell, count]) =>
        (cell === REPORTERS || readCell(cell) !== null) && typeof count === 'number' && Number.isInteger(count) && count > 0
    )
  )
}

export class UsageCounts {
  private readonly file: string
  private days = new Map<string, Day>()
  private dirty = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private writing: Promise<void> | null = null

  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.file = path.join(dataDir, 'usage.json')
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) {
        for (const [day, value] of Object.entries(parsed)) {
          if (isFunnelDay(day)) this.days.set(day, readDay(value))
        }
      }
    } catch {
      // No file is the ordinary case, and a torn one is a count lost.
    }
  }

  acceptsDay(day: string): boolean {
    const at = this.now()
    return day >= dayOf(at - ACCEPT_DAYS_BACK * DAY_MS) && day <= dayOf(at + DAY_MS)
  }

  add(payload: UsagePayload): void {
    const before = this.days.get(payload.day) ?? {}
    const day: Record<string, number> = { ...before }
    for (const [event, count] of Object.entries(payload.counts)) {
      if (!isUsageEvent(event) || !isUsageCount(count)) continue
      const cell = cellOf(event, payload)
      if (!(cell in day) && Object.keys(day).length >= MAX_CELLS) continue
      day[cell] = Math.min(CELL_MAX, (day[cell] ?? 0) + count)
    }
    day[REPORTERS] = Math.min(CELL_MAX, (day[REPORTERS] ?? 0) + 1)
    this.days.set(payload.day, day)
    this.schedule()
  }

  totals(): UsageTotals {
    const sorted = [...this.days.entries()].sort(([a], [b]) => a.localeCompare(b))
    const days = sorted.flatMap(([day, cells]) =>
      Object.entries(cells).flatMap(([cell, count]) => {
        const read = cell === REPORTERS ? null : readCell(cell)
        return read === null ? [] : [{ day, ...read, count }]
      })
    )
    const zero = Object.fromEntries(USAGE_EVENTS.map((event) => [event, 0])) as Record<UsageEvent, number>
    const totals = days.reduce((sums, row) => ({ ...sums, [row.event]: sums[row.event] + row.count }), zero)
    const reporters = Object.fromEntries(sorted.map(([day, cells]) => [day, cells[REPORTERS] ?? 0]))
    return { totals, reporters, days }
  }

  private schedule(): void {
    this.dirty = true
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, FLUSH_MS)
    this.flushTimer.unref?.()
  }

  /** Written whole and renamed, one write in flight at a time (funnel-counts.ts · flush). */
  flush(): Promise<void> {
    if (!this.dirty) return this.writing ?? Promise.resolve()
    if (this.writing) return this.writing.then(() => this.flush())
    this.dirty = false
    const cutoff = dayOf(this.now() - USAGE_KEEP_DAYS * DAY_MS)
    this.days = new Map([...this.days].filter(([day]) => day >= cutoff))
    const snapshot = JSON.stringify(Object.fromEntries(this.days))
    const tmp = `${this.file}.${process.pid}.tmp`
    this.writing = this.write(tmp, snapshot).finally(() => {
      this.writing = null
    })
    return this.writing
  }

  private async write(tmp: string, snapshot: string): Promise<void> {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      await writeFile(tmp, snapshot, { mode: 0o600 })
      await rename(tmp, this.file)
    } catch {
      // A count that could not be written is a count lost, never a request failed.
    }
  }
}
