import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { writeFileAtomic } from './atomic-file'
import { registryOrigin } from './registry-origin'
import { dayOf, isFunnelDay, osFamilyOf } from '../shared/funnel-events'
import {
  USAGE_COUNT_MAX,
  USAGE_ROUTE,
  isUsageCount,
  isUsageEvent,
  readUsagePayload,
  usageShellOf,
  type UsageEvent,
  type UsagePayload
} from '../shared/usage-events'

/**
 * THE USAGE COUNTS' CLIENT: `countUsage('terminal_opened')`, and everything else is here.
 *
 * COUNTED BY DAY, SENT BY DAY. A count goes into today's row in
 * <COOKREW_HOME>/usage.json; once a day is over it is sent as ONE request
 * (shared/usage-events.ts says what that request may hold) — or, while the ⋯
 * switch is off, moved to `local` and never sent, not even after it is turned
 * on: turning it on looks forward, as the funnel's does.
 *
 * ONE TRY. A day that does not reach the registry is dropped, not retried: a
 * usage count is not worth a retry storm when the registry is down for
 * everyone at once. That under-counts an outage, which is the honest direction.
 *
 * NEVER A SERVED SESSION, never a sandbox, never a throw: the same rules as
 * telemetry.ts, whose switch and install id this uses.
 */

const SEND_TIMEOUT_MS = 5_000
const FLUSH_MS = 10_000
/** How long a finished day is kept on this machine, sent or not. */
export const USAGE_KEEP_DAYS = 30
const DAY_MS = 86_400_000
/** How many sent crash reports are remembered as already counted. */
const COUNTED_KEPT = 200
/** Folder (beside the reports) a report is moved into once the person sent it (core/crash · MarkSent). */
export const SENT_REPORTS = path.join('crash-reports', 'sent')

type Counts = Partial<Record<UsageEvent, number>>

interface UsageLedger {
  /** Days still to be sent (today among them). */
  readonly days: Readonly<Record<string, Counts>>
  /** Days counted while off: kept here, never sent. */
  readonly local: Readonly<Record<string, Counts>>
  /** The version the last run was, so an update can be counted once. */
  readonly lastVersion?: string
  /** Sent crash reports already counted as crash_reported. */
  readonly counted: readonly string[]
}

export interface UsageDeps {
  readonly appVersion: string
  readonly base?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly platform?: string
  readonly now?: () => number
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
  readonly origin?: () => string
  /** The ⋯ switch (telemetry.ts · telemetryOn). */
  readonly isOn: () => boolean
  /** telemetry.ts · telemetryInstallId: null while off. */
  readonly installId: () => string | null
  /** Schedules the write behind a burst of counts; tests pass one that never fires. */
  readonly schedule?: (fn: () => void, ms: number) => void
  /**
   * Every count is also a step on the crash trail (crash-trail.ts · note): the
   * steps a crash report carries. Local, whatever the ⋯ switch says; it leaves
   * only inside a report the person sends.
   */
  readonly trail?: (event: UsageEvent) => void
}

export interface Usage {
  readonly count: (event: UsageEvent) => void
  /** Sends every finished day once (or files it as local while off). */
  readonly sendFinished: () => Promise<void>
  /** Writes what is in memory now. */
  readonly flush: () => void
}

const emptyLedger = (): UsageLedger => ({ days: {}, local: {}, counted: [] })

const readCountsOf = (value: unknown): Counts => {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(Object.entries(value).filter(([event, count]) => isUsageEvent(event) && isUsageCount(count)))
}

const readDays = (value: unknown): Record<string, Counts> => {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter(([day]) => isFunnelDay(day))
      .map(([day, counts]) => [day, readCountsOf(counts)])
  )
}

const loadLedger = (file: string): UsageLedger => {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    return {
      days: readDays(parsed.days),
      local: readDays(parsed.local),
      ...(typeof parsed.lastVersion === 'string' ? { lastVersion: parsed.lastVersion } : {}),
      counted: Array.isArray(parsed.counted) ? parsed.counted.filter((id): id is string => typeof id === 'string').slice(-COUNTED_KEPT) : []
    }
  } catch {
    // No file is a first run; a torn one is some counts lost, never a crash.
    return emptyLedger()
  }
}

export const usageFile = (base?: string): string => path.join(base ?? cookrewHome(), 'usage.json')

export function createUsage(deps: UsageDeps): Usage {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const base = deps.base ?? cookrewHome()
  const file = usageFile(base)
  const line = deps.fetch ?? ((url: string, init: RequestInit): Promise<Response> => fetch(url, init))
  const origin = deps.origin ?? registryOrigin
  const schedule =
    deps.schedule ??
    ((fn: () => void, ms: number): void => {
      setTimeout(fn, ms).unref?.()
    })
  const sandboxed = env.COOKREW_SERVED === '1' || (env.COOKREW_SESSION ?? '') !== ''
  const shell = usageShellOf(env)

  let ledger: UsageLedger = sandboxed ? emptyLedger() : loadLedger(file)
  let pending = false

  const flush = (): void => {
    pending = false
    if (sandboxed) return
    try {
      writeFileAtomic(file, `${JSON.stringify(ledger, null, 2)}\n`)
    } catch {
      // A count that could not be written is a count lost.
    }
  }

  const later = (): void => {
    if (pending) return
    pending = true
    schedule(flush, FLUSH_MS)
  }

  const add = (event: UsageEvent, by = 1): void => {
    const day = dayOf(now())
    const bucket = deps.isOn() ? 'days' : 'local'
    const cutoff = dayOf(now() - USAGE_KEEP_DAYS * DAY_MS)
    const retained = Object.fromEntries(Object.entries(ledger[bucket]).filter(([key]) => key >= cutoff))
    const counts = retained[day] ?? {}
    const next = Math.min(USAGE_COUNT_MAX, (counts[event] ?? 0) + by)
    ledger = { ...ledger, [bucket]: { ...retained, [day]: { ...counts, [event]: next } } }
    try {
      deps.trail?.(event)
    } catch {
      // A step lost, never a count.
    }
  }

  const count = (event: UsageEvent): void => {
    if (sandboxed || !isUsageEvent(event)) return
    try {
      add(event)
      later()
    } catch {
      // Never worth an exception in someone's terminal.
    }
  }

  /** Reports the person chose to send since the last run (core/crash moves them into sent/). */
  const countSentReports = (): void => {
    let names: string[]
    try {
      names = readdirSync(path.join(base, SENT_REPORTS)).filter((name) => name.endsWith('.json'))
    } catch {
      return
    }
    const fresh = names.filter((name) => !ledger.counted.includes(name))
    if (fresh.length === 0) return
    add('crash_reported', fresh.length)
    ledger = { ...ledger, counted: [...ledger.counted, ...fresh].slice(-COUNTED_KEPT) }
  }

  const post = async (payload: UsagePayload): Promise<void> => {
    try {
      await line(`${origin()}${USAGE_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
      })
    } catch {
      // One try: see the header.
    }
  }

  const sendFinished = async (): Promise<void> => {
    if (sandboxed) return
    const today = dayOf(now())
    const finished = Object.keys(ledger.days).filter((day) => day < today).sort()
    if (finished.length === 0) return
    const on = deps.isOn()
    const installId = on ? deps.installId() : null
    const cutoff = dayOf(now() - USAGE_KEEP_DAYS * DAY_MS)
    const outgoing: UsagePayload[] = []
    let local = { ...ledger.local }
    for (const day of finished) {
      const counts = ledger.days[day] ?? {}
      const payload =
        installId === null
          ? null
          : readUsagePayload({
              appVersion: deps.appVersion,
              osFamily: osFamilyOf(deps.platform ?? process.platform),
              shell,
              installId,
              day,
              counts
            })
      if (payload !== null && day >= cutoff) outgoing.push(payload)
      else if (Object.keys(counts).length > 0) local = { ...local, [day]: counts }
    }
    // Off the books BEFORE the requests: a day is tried once, whatever happens to it.
    const days = Object.fromEntries(Object.entries(ledger.days).filter(([day]) => !finished.includes(day)))
    ledger = { ...ledger, days, local: Object.fromEntries(Object.entries(local).filter(([day]) => day >= cutoff)) }
    flush()
    for (const payload of outgoing) {
      if (!deps.isOn()) break
      await post(payload)
    }
  }

  // Once per run, at the start: an update since the last run, and reports sent since.
  if (!sandboxed) {
    try {
      if (ledger.lastVersion !== undefined && ledger.lastVersion !== deps.appVersion) add('update_installed')
      ledger = { ...ledger, lastVersion: deps.appVersion }
      countSentReports()
      add('app_started')
      later()
    } catch {
      // See count.
    }
  }

  return { count, sendFinished, flush }
}

let started: Usage | null = null

export function startUsage(deps: UsageDeps): Usage {
  started = createUsage(deps)
  return started
}

export function stopUsage(): void {
  started = null
}

/** THE ONE-LINE API. A no-op before startUsage, so a test importing a call site never writes a real home. */
export const countUsage = (event: UsageEvent): void => {
  started?.count(event)
}

export const sendUsage = (): Promise<void> => started?.sendFinished() ?? Promise.resolve()

export const flushUsage = (): void => {
  started?.flush()
}
