/**
 * THE STEPS BEFORE A CRASH — Sentry breadcrumbs, kept on this machine.
 *
 * Each process keeps its own last steps in
 * <COOKREW_HOME>/crash-reports/breadcrumbs/<daemon|app>.jsonl, one
 * `{"t": <ms>, "e": <name>, "d": <fields>}` a line, appended the moment the step
 * happens, so a process that dies the next instant still leaves it behind (a
 * line torn by that death is passed over when read). The daemon writes its
 * usage counts' events (main/crash-trail.ts); the MyGo app its own few
 * (native/core/crash/trail.go). Each starts its file afresh with each run.
 *
 * WHAT A STEP MAY HOLD: a name on its process's list below, the moment, and only
 * the fields that name lists, each a short word or a small whole number — never
 * a path, a prompt, a card's or a person's name, a URL. Anything else in a line
 * is left out, never passed on, so a file written by another version or by hand
 * cannot put text into a report.
 *
 * WHERE THEY GO: every crash report carries both processes' steps from the
 * TRAIL_AGE_MS before it, at most TRAIL_ENTRIES, as the event's `breadcrumbs` —
 * redacted with the rest of the event (crash-redact.ts), shown in the sheet's
 * View report, and sent only with the report, when the person says so.
 *
 * Two copies of these rules exist (this, and trail.go), held to one list of
 * cases: tests/fixtures/crash-trail-cases.json.
 */

import { USAGE_EVENTS } from './usage-events'

export type TrailSource = 'daemon' | 'app'

/** At one moment, the app's step comes first; then each file's own order. */
const TRAIL_SOURCES: readonly TrailSource[] = ['app', 'daemon']

/** Inside crash-reports/. */
export const TRAIL_DIR = 'breadcrumbs'
export const TRAIL_FILES: Readonly<Record<TrailSource, string>> = { daemon: 'daemon.jsonl', app: 'app.jsonl' }
/** Steps a report carries, at most (Sentry's own default). */
export const TRAIL_ENTRIES = 100
/** How far back from the report a step may be. */
export const TRAIL_AGE_MS = 30 * 60_000

/** Each process's step names, and the fields each may carry. */
export const TRAIL_EVENTS: Readonly<Record<TrailSource, Readonly<Record<string, readonly string[]>>>> = {
  // The daemon's steps are its usage counts (usage.ts · add), and carry nothing but their names.
  daemon: Object.fromEntries(USAGE_EVENTS.map((event) => [event, []])),
  // The MyGo app's own (native/crash_desktop.go · crashNote).
  app: {
    app_started: [],
    daemon_started: [],
    daemon_exited: ['code', 'signal'],
    power: ['state'],
    open_url: ['scheme'],
    second_instance: [],
    quit: [],
    relaunch: []
  }
}

export interface TrailEntry {
  /** When, in ms since the epoch. */
  readonly t: number
  readonly e: string
  readonly d?: Readonly<Record<string, string | number>>
}

/** A step as a Sentry breadcrumb (https://develop.sentry.dev/sdk/data-model/event-payloads/breadcrumbs/). */
export interface TrailBreadcrumb {
  /** Seconds since the epoch. */
  readonly timestamp: number
  readonly type: 'default'
  readonly category: TrailSource
  readonly level: 'info'
  readonly message: string
  readonly data?: Readonly<Record<string, string | number>>
}

/** A field's value: a short word (a redaction's [token] included) or a small whole number. */
const WORD = /^[A-Za-z0-9_.[\]-]{1,40}$/
const INT_MAX = 2_147_483_647
/** A line longer than this is no step of ours. */
const LINE_MAX = 1_024

export const trailLine = (entry: TrailEntry): string => `${JSON.stringify(entry)}\n`

export const isTrailEvent = (source: TrailSource, event: unknown): event is string =>
  typeof event === 'string' && Object.hasOwn(TRAIL_EVENTS[source], event)

const fieldValue = (value: unknown): string | number | undefined => {
  if (typeof value === 'string') return WORD.test(value) ? value : undefined
  if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= INT_MAX) return value
  return undefined
}

/** One step of `source`, or null: a name on its list, a time, and its listed fields only. */
export function readTrailEntry(source: TrailSource, value: unknown): TrailEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { t, e, d } = value as Record<string, unknown>
  if (typeof t !== 'number' || !Number.isSafeInteger(t) || t <= 0 || !isTrailEvent(source, e)) return null
  const fields: Record<string, string | number> = {}
  if (typeof d === 'object' && d !== null && !Array.isArray(d)) {
    // The list is walked, not the line: a key it does not name is never even read.
    for (const key of TRAIL_EVENTS[source][e] ?? []) {
      const field = Object.hasOwn(d, key) ? fieldValue((d as Record<string, unknown>)[key]) : undefined
      if (field !== undefined) fields[key] = field
    }
  }
  return Object.keys(fields).length > 0 ? { t, e, d: fields } : { t, e }
}

/** A trail file's steps, in its order; a torn or foreign line is passed over. */
export function readTrail(text: string, source: TrailSource): TrailEntry[] {
  const out: TrailEntry[] = []
  for (const line of text.split('\n')) {
    if (line === '' || line.length > LINE_MAX) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    const entry = readTrailEntry(source, value)
    if (entry !== null) out.push(entry)
  }
  return out
}

/**
 * The breadcrumbs a report made at `until` carries: both trails' steps from the
 * TRAIL_AGE_MS before it, in time order, the newest TRAIL_ENTRIES. No `until`
 * (null): a run found unclean at the next start, whose window ends at its own
 * newest step rather than now.
 */
export function trailBreadcrumbs(texts: Partial<Record<TrailSource, string>>, until: number | null): TrailBreadcrumb[] {
  const steps = TRAIL_SOURCES.flatMap((source) => readTrail(texts[source] ?? '', source).map((entry) => ({ source, entry })))
  if (steps.length === 0) return []
  const end = until ?? steps.reduce((newest, { entry }) => Math.max(newest, entry.t), 0)
  return steps
    .filter(({ entry }) => entry.t >= end - TRAIL_AGE_MS)
    .sort((a, b) => a.entry.t - b.entry.t)
    .slice(-TRAIL_ENTRIES)
    .map(({ source, entry }) => ({
      timestamp: entry.t / 1000,
      type: 'default' as const,
      category: source,
      level: 'info' as const,
      message: entry.e,
      ...(entry.d === undefined ? {} : { data: entry.d })
    }))
}
