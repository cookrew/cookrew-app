/**
 * THE USAGE COUNTS' ALLOWLIST — the second half of the privacy promise, beside
 * funnel-events.ts and held to the same rules.
 *
 * Where the funnel says "this install got this far, once", usage says "this
 * install did these core things this many times on this UTC day". The app
 * counts on disk, sends one row per finished day, and the registry accepts a
 * row through the same `readUsagePayload` the app built it with: nothing can
 * leave that this file did not name, and nothing can be counted that it would
 * refuse.
 *
 * Every field is a closed set or a shape too narrow to carry text: event names
 * are this list, a count is a small integer, a version is numbers, an OS is a
 * family, a shell is one of two words, an id is a random UUID, a time is a UTC
 * day. Never a prompt, a path, a card name, a username, an email, a repo or
 * model output. Errors are not here either: crashes go to their own pipe, and
 * only with the person's say-so (crash-report.ts).
 *
 * Same switch as the funnel: the ⋯ row, COOKREW_TELEMETRY=0, and the default
 * in funnel-events.ts (TELEMETRY_DEFAULT_ON, packaged builds only).
 */

import { isFunnelDay, isFunnelVersion, isOsFamily, type OsFamily } from './funnel-events'

export const USAGE_EVENTS = [
  'app_started',
  'workspace_created',
  'terminal_opened',
  'agent_started',
  'browser_card_opened',
  'room_shared',
  'pair_started',
  'pair_done',
  'update_installed',
  'crash_reported'
] as const
export type UsageEvent = (typeof USAGE_EVENTS)[number]

/** Which desktop counted it: the MyGo app, or the Electron one it replaces. */
export const USAGE_SHELLS = ['mygo', 'electron'] as const
export type UsageShell = (typeof USAGE_SHELLS)[number]

export interface UsagePayload {
  readonly appVersion: string
  readonly osFamily: OsFamily
  readonly shell: UsageShell
  /** The same random install id the funnel mints, tied to nothing else. */
  readonly installId: string
  /** A UTC day. Nothing finer exists on the wire. */
  readonly day: string
  /** Only events that happened; each a whole number, 1 to USAGE_COUNT_MAX. */
  readonly counts: Readonly<Partial<Record<UsageEvent, number>>>
}

export const USAGE_PAYLOAD_KEYS = ['appVersion', 'osFamily', 'shell', 'installId', 'day', 'counts'] as const satisfies readonly (keyof UsagePayload)[]

/** Where an install posts a day, and where the owner reads the totals. */
export const USAGE_ROUTE = '/v1/usage'

/** A day's count is capped: a loop on someone's machine is not a signal worth a bigger number. */
export const USAGE_COUNT_MAX = 10_000

const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export const isUsageEvent = (value: unknown): value is UsageEvent => (USAGE_EVENTS as readonly unknown[]).includes(value)

export const isUsageShell = (value: unknown): value is UsageShell => (USAGE_SHELLS as readonly unknown[]).includes(value)

export const isUsageCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= USAGE_COUNT_MAX

const readCounts = (value: unknown): Partial<Record<UsageEvent, number>> | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const entries = Object.entries(value)
  if (entries.length === 0) return null
  if (!entries.every(([event, count]) => isUsageEvent(event) && isUsageCount(count))) return null
  return Object.fromEntries(entries) as Partial<Record<UsageEvent, number>>
}

/**
 * A payload, or null. As with the funnel, an extra key — at the top or among
 * the counts — is a refusal rather than something to strip.
 */
export function readUsagePayload(value: unknown): UsagePayload | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const keys = Object.keys(row)
  if (keys.length !== USAGE_PAYLOAD_KEYS.length) return null
  if (!keys.every((key) => (USAGE_PAYLOAD_KEYS as readonly string[]).includes(key))) return null
  const { appVersion, osFamily, shell, installId, day } = row
  if (!isFunnelVersion(appVersion) || !isOsFamily(osFamily) || !isUsageShell(shell) || !isFunnelDay(day)) return null
  if (typeof installId !== 'string' || !INSTALL_ID.test(installId)) return null
  const counts = readCounts(row.counts)
  if (counts === null) return null
  return { appVersion, osFamily, shell, installId, day, counts }
}

/** The shell this daemon serves, from what launched it (native/connect_desktop.go · COOKREW_SHELL=native). */
export const usageShellOf = (env: Readonly<Record<string, string | undefined>>): UsageShell =>
  env.COOKREW_SHELL === 'native' ? 'mygo' : 'electron'
