import { createStackParser, exceptionFromError, uuid4, type Breadcrumb, type Event, type StackFrame, type StackLineParser } from '@sentry/core'
import { readdirSync } from 'node:fs'
import { homedir, release } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { writeFileAtomic } from './atomic-file'
import { redactDeep } from '../shared/crash-redact'
import {
  CRASH_DIR,
  CRASH_REPORT_SCHEMA,
  type CrashKind,
  type CrashReportFile
} from '../shared/crash-report'
import type { TrailBreadcrumb } from '../shared/crash-trail'
import { usageShellOf } from '../shared/usage-events'

/**
 * THE DAEMON'S CRASH REPORTS — captured and packaged as Sentry events with
 * @sentry/core, and never sent from here.
 *
 * Why @sentry/core and not @sentry/node: the node SDK (11.x) brings
 * OpenTelemetry, bundler plugins and runtime injection, and instruments the
 * process it is loaded into. This daemon wants none of that, only the event
 * format and the stack parsing; the node SDK's own events are built from this
 * same core.
 *
 * `beforeSend` is the one door every event goes through: it redacts every
 * string (shared/crash-redact.ts), writes the report to
 * <COOKREW_HOME>/crash-reports/<event id>.json, and returns null — nothing is
 * handed to a transport, because there is none. The MyGo app shows the report
 * and sends it only when the person says so (native/app/crash_sheet.go).
 *
 * Synchronous on purpose: an uncaughtException is followed by app.exit at once
 * (process-guards.ts), and a report written by a promise would never land.
 */

/**
 * V8's `    at fn (file:line:col)` and `    at file:line:col`, each maybe
 * `async`. The `async` is the frame's, not its file's: `at async node:…:650:26`
 * is the runtime's own module loader (a real GlitchTip showed it as ours).
 */
const v8Line: StackLineParser = [
  90,
  (line: string): StackFrame | undefined => {
    const match = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(line)
    if (match === null) return undefined
    const filename = match[2]
    return {
      function: match[1] ?? '?',
      filename,
      lineno: Number(match[3]),
      colno: Number(match[4]),
      in_app: !filename.startsWith('node:') && !filename.includes('/node_modules/')
    }
  }
]

export const stackParser = createStackParser(v8Line)

/** What a SyntaxError's message becomes: JSON.parse's quotes its input, which can be anything. */
export const SYNTAX_ERROR_OMITTED = 'message omitted (a SyntaxError can quote its input)'

export interface CrashReporterDeps {
  readonly appVersion: string
  readonly base?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly home?: string
  readonly now?: () => number
  readonly pid?: number
  readonly platform?: string
  readonly osRelease?: string
  /**
   * The steps before it (crash-trail.ts · breadcrumbs): this daemon's and the
   * app's, carried as the event's breadcrumbs and redacted with it.
   */
  readonly breadcrumbs?: () => readonly TrailBreadcrumb[]
}

export interface CrashReporter {
  /** Captures `value` as a report of `kind`. Never throws; returns the report's id, or null if none was written. */
  readonly capture: (kind: Extract<CrashKind, 'js-exception' | 'js-rejection'>, value: unknown) => string | null
  /** The one door: redact, write, and send nothing (null). Exported for its tests. */
  readonly beforeSend: (event: Event, kind: CrashKind) => null
}

/** Rejections a run may write: the process survives them, and a loop must not fill the disk. */
export const REJECTIONS_PER_RUN = 3

const osName = (platform: string): string =>
  platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform

const asError = (value: unknown): Error => {
  if (value instanceof Error) return value
  const error = new Error(typeof value === 'string' ? value : `Non-Error rejection: ${Object.prototype.toString.call(value)}`)
  error.stack = `${error.name}: ${error.message}`
  return error
}

export function createCrashReporter(deps: CrashReporterDeps): CrashReporter {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const home = deps.home ?? homedir()
  const dir = path.join(deps.base ?? cookrewHome(env as NodeJS.ProcessEnv), CRASH_DIR)
  const shell = usageShellOf(env)
  const platform = deps.platform ?? process.platform
  const sandboxed = env.COOKREW_SERVED === '1' || (env.COOKREW_SESSION ?? '') !== ''
  const rejections = new Set<string>()

  /** The steps before it; a trail that cannot be read is a report without steps, never no report. */
  const stepsBefore = (): Breadcrumb[] => {
    try {
      return [...(deps.breadcrumbs?.() ?? [])]
    } catch {
      return []
    }
  }

  const beforeSend = (event: Event, kind: CrashKind): null => {
    const clean = redactDeep(event, home)
    const id = clean.event_id ?? uuid4()
    const report: CrashReportFile = {
      schema: CRASH_REPORT_SCHEMA,
      id,
      kind,
      createdAt: new Date(now()).toISOString(),
      pid: deps.pid ?? process.pid,
      event: { ...clean, event_id: id } as Record<string, unknown>,
      attachments: []
    }
    writeFileAtomic(path.join(dir, `${id}.json`), `${JSON.stringify(report, null, 2)}\n`)
    return null
  }

  const capture: CrashReporter['capture'] = (kind, value) => {
    if (sandboxed) return null
    try {
      const error = asError(value)
      const exception = exceptionFromError(stackParser, error)
      // The message is kept (redacted in beforeSend, and shown in full in View report before
      // anything is sent), except a SyntaxError's: JSON.parse quotes the text it was given.
      if (error instanceof SyntaxError || exception.type === 'SyntaxError') exception.value = SYNTAX_ERROR_OMITTED
      // One report per kind of rejection, and only a few a run.
      if (kind === 'js-rejection') {
        const top = exception.stacktrace?.frames?.at(-1)
        const key = `${exception.type}|${top?.filename ?? ''}|${top?.function ?? ''}`
        if (rejections.has(key) || rejections.size >= REJECTIONS_PER_RUN) return null
        rejections.add(key)
      }
      const id = uuid4()
      const steps = stepsBefore()
      const event: Event = {
        ...(steps.length > 0 ? { breadcrumbs: steps } : {}),
        event_id: id,
        timestamp: now() / 1000,
        platform: 'node',
        level: kind === 'js-exception' ? 'fatal' : 'error',
        release: `cookrew@${deps.appVersion}`,
        environment: shell,
        tags: { kind, shell, process: 'cookrewd' },
        contexts: {
          os: { name: osName(platform), version: deps.osRelease ?? release() },
          runtime: { name: 'node', version: process.version }
        },
        exception: { values: [exception] }
      }
      beforeSend(event, kind)
      return id
    } catch {
      // A report that could not be written is a report lost, never a second fault.
      return null
    }
  }

  return { capture, beforeSend }
}

let started: CrashReporter | null = null

export function startCrashReports(deps: CrashReporterDeps): CrashReporter {
  started = createCrashReporter(deps)
  return started
}

/** For process-guards: a no-op before startCrashReports. */
export const captureCrash = (kind: 'js-exception' | 'js-rejection', value: unknown): string | null =>
  started?.capture(kind, value) ?? null

/** The reports waiting in a folder (for tests and the CLI; the app reads them itself). */
export const pendingReports = (base?: string): string[] => {
  try {
    return readdirSync(path.join(base ?? cookrewHome(), CRASH_DIR)).filter((name) => /^[0-9a-f]{32}\.json$/.test(name))
  } catch {
    return []
  }
}
