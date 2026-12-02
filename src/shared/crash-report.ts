/**
 * A CRASH REPORT ON DISK — <COOKREW_HOME>/crash-reports/<id>.json.
 *
 * Written by whichever process saw the failure (the daemon here, the MyGo app in
 * native/core/crash) and only ever SENT by the MyGo app, after the person says
 * so in its sheet (native/app/crash_sheet.go). The payload is a Sentry event
 * (https://develop.sentry.dev/sdk/data-model/event-payloads/) plus plain-text
 * attachments: what goes out is one Sentry envelope built from this file, to
 * the DSN the build names — our own Sentry-compatible server.
 *
 * Every string in it was redacted (crash-redact.ts) before it was written.
 * Nothing in this folder leaves on its own. Errors and product counts are two
 * pipes: usage-events.ts never carries a crash, this never carries a count.
 */

export const CRASH_REPORT_SCHEMA = 1

export const CRASH_KINDS = [
  /** The daemon's uncaughtException (the process then exits). */
  'js-exception',
  /** The daemon's unhandledRejection (survived; at most a few a run). */
  'js-rejection',
  /** The MyGo app panicked (recovered in main, or its crash output found at the next start). */
  'go-panic',
  /** The MyGo app did not quit normally last time, and left no panic behind. */
  'unclean-exit',
  /** cookrewd ended on its own, with an exit code or a signal. */
  'daemon-exit',
  /** The person's own "Report a problem…", with no crash behind it. */
  'user-report'
] as const
export type CrashKind = (typeof CRASH_KINDS)[number]

export interface CrashAttachment {
  readonly filename: string
  readonly contentType: 'text/plain'
  readonly text: string
}

export interface CrashReportFile {
  readonly schema: typeof CRASH_REPORT_SCHEMA
  /** The Sentry event id: 32 lowercase hex. */
  readonly id: string
  readonly kind: CrashKind
  readonly createdAt: string
  /** The writing process, so the app can join the daemon's report to its exit. Never sent. */
  readonly pid?: number
  readonly event: Readonly<Record<string, unknown>>
  readonly attachments: readonly CrashAttachment[]
}

export const CRASH_DIR = 'crash-reports'

/** A report's attachment may hold this much text; more is cut from the front (the end is what failed). */
export const ATTACHMENT_MAX = 64 * 1024
/** Lines of the daemon's log a report carries. */
export const LOG_TAIL_LINES = 200

export const isCrashKind = (value: unknown): value is CrashKind => (CRASH_KINDS as readonly unknown[]).includes(value)

export const isEventId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)

/** The end of `text`, at most ATTACHMENT_MAX characters. */
export const tailOf = (text: string): string => (text.length > ATTACHMENT_MAX ? text.slice(text.length - ATTACHMENT_MAX) : text)
