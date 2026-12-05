import { isCrashKind, type CrashKind } from '../../src/shared/crash-report'

/**
 * WHAT A CRASH MAY SAY IN PUBLIC — the GitHub issue the crash bridge files
 * (crash-issues.ts) in cookrew/cookrew-app, a public repository.
 *
 * Built from GlitchTip's API answers, never from the alert's words, and only
 * from fields with a shape too narrow to carry what a person wrote or had on
 * screen: the kind of report (a closed list), the exception's TYPE (an
 * identifier, never its message), versions (cookrew@x.y.z), the shell and OS
 * (closed lists), counts, times, and the innermost frames of OUR code — a
 * function name and a file under out/, native/ or src/, with its line. A
 * field that does not have its shape is left out or shown as `?`.
 *
 * Never here: the message, the steps before the crash (breadcrumbs), the log
 * lines, the person's note, paths outside our folders. They stay in GlitchTip,
 * behind its sign-in, and the issue links there.
 */

type Json = Record<string, unknown>

const obj = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** An exception's type: TypeError, *runtime.TypeAssertionError. */
const TYPE = /^\*?[A-Za-z_$][A-Za-z0-9_$.]{0,79}$/
const RELEASE = /^cookrew@\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/
/** A function's name: no @ (a mention), # (a link), ` or | (the markdown), no quote, no colon. */
const FUNCTION = /^[A-Za-z0-9_.$<>()*[\] -]{1,80}$/
const FILE = /^[A-Za-z0-9_.\-/]{1,120}$/
/** The daemon-exit report's own tag (native/core/crash · DaemonExit). */
const EXIT = /^(?:exit code -?\d{1,5}|signal [a-z][a-z -]{0,30})$/
/** Our code's own folders: a frame's file is shown from one of them, or not at all. */
const ANCHORS = ['/out/', '/native/', '/src/'] as const
/** The app's Go module: its frames are ours, another module's are not. */
const GO_MODULE = 'github.com/cookrew/cookrew-app/'
const FRAMES_SHOWN = 5

const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'] as const
const STATUSES = ['unresolved', 'resolved', 'ignored'] as const
const PROCESSES = ['cookrewd', 'app'] as const
const SHELLS = ['mygo', 'electron'] as const
const SYSTEMS = ['macOS', 'Windows', 'Linux'] as const

const oneOf = <T extends string>(choices: readonly T[], value: unknown): T | '' => ((choices as readonly unknown[]).includes(value) ? (value as T) : '')

export interface CrashSummary {
  /** GlitchTip's issue id: the fingerprint's group, and the bridge's key. */
  readonly id: number
  readonly title: string
  /** The exception's type; '' for a report with no exception (a message). */
  readonly type: string
  readonly kind: CrashKind | ''
  readonly process: (typeof PROCESSES)[number] | ''
  readonly release: string
  readonly firstRelease: string
  readonly environment: (typeof SHELLS)[number] | ''
  readonly os: (typeof SYSTEMS)[number] | ''
  readonly exit: string
  readonly level: (typeof LEVELS)[number] | ''
  readonly status: (typeof STATUSES)[number] | ''
  readonly count: number
  /** ISO times, '' when GlitchTip gave none. */
  readonly firstSeen: string
  readonly lastSeen: string
  /** Innermost first: `function (file:line)`. */
  readonly frames: readonly string[]
  /** The innermost frame's function, '' if it has none that may be shown. */
  readonly top: string
  readonly link: string
  /** An error or a fatal, and not a person's own report: a crash to file. */
  readonly filable: boolean
}

/**
 * A version's numbers, from `cookrew@0.7.6`, `v0.7.6` or `0.7.6` (a milestone's
 * title, a release) with its prerelease, if any (0.7.6-preview.x: 'preview.x');
 * null for anything else. compareVersions orders them.
 */
export const versionIn = (text: string): Version | null => {
  const match = /^(?:cookrew@|v)?(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-([0-9A-Za-z]{1,40}(?:\.[0-9A-Za-z]{1,40}){0,8}))?$/.exec(text.trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ''] : null
}

/** major, minor, patch, and the prerelease ('' for a release): 0.7.8-preview.202612041722. */
export type Version = readonly [number, number, number, string]

const NUMERIC = /^\d+$/

/** Semver's prerelease order: '' (a release) after any prerelease; then identifier by identifier. */
const comparePrerelease = (a: string, b: string): number => {
  if (a === b) return 0
  if (a === '') return 1
  if (b === '') return -1
  const x = a.split('.')
  const y = b.split('.')
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i] ?? ''
    const q = y[i] ?? ''
    if (p === q) continue
    const pn = NUMERIC.test(p)
    const qn = NUMERIC.test(q)
    if (pn && qn) return p.length - q.length || (p < q ? -1 : 1)
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return x.length - y.length
}

/**
 * Negative, zero or positive, as a is older than, the same as, or newer than b,
 * as semver orders them: a prerelease is BEFORE its release (0.7.8-preview.x <
 * 0.7.8). Crash issue #141: read as equal, `ship 0.7.8` took a crash last seen
 * in a 0.7.8 preview from before the fix for "seen in the fixed version".
 */
export const compareVersions = (a: Version, b: Version): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || comparePrerelease(a[3], b[3])

/**
 * A version the release pipeline made: a published tag (0.7.8) or a preview
 * stamped with its UTC minute (0.7.8-preview.202612041722; publish's
 * release.sh · `date -u +%Y%m%d%H%M`). Only these may judge a fix: reopen an
 * issue, mark a regression, or keep one open at ship. Anything else — a lane's
 * demo copy (0.7.10-demo.1205 reopened #141), -dev, a bare branch name — is
 * reported, never acted on.
 */
export const isPipelineVersion = (text: string): boolean => PIPELINE_VERSION.test(text.trim())

/**
 * The one pattern for "the release pipeline made it", shared with the app:
 * native/crash_desktop.go · pipelineVersion sends reports only from such a
 * build, and its test reads this line to check the two agree. Keep it on one
 * line, as a literal.
 */
export const PIPELINE_VERSION = /^(?:cookrew@|v)?\d{1,4}\.\d{1,4}\.\d{1,4}(?:-preview\.\d{12})?$/

export const isoOf = (value: unknown): string => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? new Date(ms).toISOString() : ''
}

const tagsOf = (event: Json): Record<string, string> => {
  const tags = event.tags
  if (Array.isArray(tags)) {
    return Object.fromEntries(tags.map(obj).filter((t) => typeof t.key === 'string' && typeof t.value === 'string').map((t) => [t.key as string, t.value as string]))
  }
  return Object.fromEntries(Object.entries(obj(tags)).filter(([, v]) => typeof v === 'string')) as Record<string, string>
}

/** The exception that was thrown last (Sentry lists a chain cause first). */
const exceptionOf = (event: Json): Json => {
  const entry = list(event.entries).map(obj).find((e) => e.type === 'exception')
  const values = list(obj(entry?.data).values).map(obj)
  return values.at(-1) ?? obj(list(obj(event.exception).values).at(-1))
}

const fileOf = (frame: Json): string | null => {
  // "async node:…" is how a daemon before 0.7.5 wrote V8's async frames: the runtime's, not ours.
  const paths = [str(frame.abs_path) || str(frame.absPath), str(frame.filename)].map((p) => p.replaceAll('\\', '/').replace(/^async /, ''))
  if (paths.some((p) => p.includes('/node_modules/') || p.startsWith('node:'))) return null
  for (const p of paths) {
    for (const anchor of ANCHORS) {
      const at = p.lastIndexOf(anchor)
      const rel = at >= 0 ? p.slice(at + 1) : ANCHORS.some((a) => p.startsWith(a.slice(1))) ? p : ''
      if (rel !== '' && FILE.test(rel) && !rel.split('/').includes('..')) return rel
    }
  }
  return '?'
}

const functionOf = (frame: Json): string | null => {
  const fn = str(frame.function)
  const module = str(frame.module)
  let name = fn
  if (module !== '') {
    // A Go frame: the app's own packages (and main), never a library's.
    if (module !== 'main' && !module.startsWith(GO_MODULE)) return null
    name = `${module.split('/').at(-1)}.${fn}`
  }
  return FUNCTION.test(name) && !name.includes('  ') ? name : '?'
}

const lineOf = (frame: Json): number | null => {
  const line = frame.lineno ?? frame.lineNo
  return typeof line === 'number' && Number.isInteger(line) && line > 0 && line < 10_000_000 ? line : null
}

/** Our own frames, innermost first: `function (file:line)`. */
const framesOf = (exception: Json): { shown: string[]; top: string } => {
  const frames = list(obj(exception.stacktrace).frames).map(obj)
  const ours: { fn: string; file: string; line: number | null }[] = []
  for (const frame of [...frames].reverse()) {
    if (frame.in_app !== true && frame.inApp !== true) continue
    const file = fileOf(frame)
    const fn = functionOf(frame)
    if (file === null || fn === null) continue
    ours.push({ fn, file, line: lineOf(frame) })
    if (ours.length === FRAMES_SHOWN) break
  }
  const shown = ours.map(({ fn, file, line }) => `${fn} (${file}${line === null || file === '?' ? '' : `:${line}`})`)
  const top = ours[0]?.fn ?? ''
  return { shown, top: top === '?' ? '' : top }
}

const titleOf = (s: Omit<CrashSummary, 'title'>): string => {
  if (s.type === '' && s.kind === 'daemon-exit') return `[crash] cookrewd quit unexpectedly${s.exit === '' ? '' : ` (${s.exit})`}`
  if (s.type === '' && s.kind === 'unclean-exit') return '[crash] Cookrew did not quit normally'
  const what = s.type !== '' ? s.type : s.kind === 'go-panic' ? 'panic' : s.kind !== '' ? s.kind : 'error'
  const rejection = s.kind === 'js-rejection' ? ' (unhandled rejection)' : ''
  return `[crash] ${what}${rejection}${s.top === '' ? '' : ` in ${s.top}`}`.slice(0, 200)
}

/** What may be said in public of GlitchTip issue `rawIssue`, by its latest event. */
export function publicSummary(rawIssue: unknown, rawEvent: unknown, link: string): CrashSummary {
  const issue = obj(rawIssue)
  const event = obj(rawEvent)
  const tags = tagsOf(event)
  const exception = exceptionOf(event)
  const { shown, top } = framesOf(exception)
  const typeOf = [str(exception.type), str(obj(issue.metadata).type)].find((t) => TYPE.test(t)) ?? ''
  const releaseOf = (...values: unknown[]): string => values.map(str).find((r) => RELEASE.test(r)) ?? ''
  const count = Number.parseInt(str(issue.count) || String(issue.count ?? ''), 10)
  const tagKind: unknown = tags.kind
  const kind: CrashKind | '' = isCrashKind(tagKind) ? tagKind : ''
  const level = oneOf(LEVELS, issue.level ?? event.level)
  const base = {
    id: Number(issue.id),
    type: typeOf,
    kind,
    process: oneOf(PROCESSES, tags.process),
    release: releaseOf(tags.release, obj(issue.lastRelease).version, obj(issue.lastRelease).shortVersion),
    firstRelease: releaseOf(obj(issue.firstRelease).version, obj(issue.firstRelease).shortVersion),
    environment: oneOf(SHELLS, tags.environment),
    os: oneOf(SYSTEMS, tags['os.name'] ?? obj(obj(event.contexts).os).name),
    exit: EXIT.test(tags.exit ?? '') ? (tags.exit as string) : '',
    level,
    status: oneOf(STATUSES, issue.status),
    count: Number.isSafeInteger(count) && count >= 0 ? count : 0,
    firstSeen: isoOf(issue.firstSeen),
    lastSeen: isoOf(issue.lastSeen),
    frames: shown,
    top,
    link,
    filable: (level === 'error' || level === 'fatal') && kind !== 'user-report'
  }
  return { ...base, title: titleOf(base) }
}

/**
 * The line in an issue's body the bridge finds it by again (crash-issues.ts ·
 * adopt): GlitchTip's id AND when that issue was first seen, since a GlitchTip
 * started over numbers its issues from 1 again, and an id alone would then
 * name another crash's issue.
 */
export const issueMarker = (id: number, firstSeen: string): string =>
  `<!-- cookrew-crash glitchtip-issue=${id} first-seen=${firstSeen === '' ? 'unknown' : firstSeen} -->`

/** The GlitchTip issue a body's marker names; null: no marker, so not an issue the bridge filed. */
export const issueMarkerIn = (body: unknown): { readonly id: number; readonly firstSeen: string } | null => {
  const match = /<!-- cookrew-crash glitchtip-issue=(\d{1,12}) first-seen=(\S{1,40}) -->/.exec(typeof body === 'string' ? body : '')
  if (match === null) return null
  const id = Number(match[1])
  return Number.isSafeInteger(id) && id > 0 ? { id, firstSeen: match[2] === 'unknown' ? '' : String(match[2]) } : null
}

const when = (iso: string): string => (iso === '' ? '—' : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`)

const tableOf = (s: CrashSummary): string => {
  const version =
    s.release === '' ? '—' : `\`${s.release}\`${s.firstRelease !== '' && s.firstRelease !== s.release ? ` (first seen in \`${s.firstRelease}\`)` : ''}`
  const rows: [string, string][] = [
    ['Kind', [s.kind || '—', s.process === '' ? '' : `(${s.process})`].filter(Boolean).join(' ')],
    ['Version', version],
    ...(s.exit === '' ? [] : ([['Exit', s.exit]] as [string, string][])),
    ['Shell', s.environment || '—'],
    ['OS', s.os || '—'],
    ['Events', String(s.count)],
    ['First seen', when(s.firstSeen)],
    ['Last seen', when(s.lastSeen)],
    ['GlitchTip', s.status || '—']
  ]
  return ['| | |', '|---|---|', ...rows.map(([key, value]) => `| ${key} | ${value} |`)].join('\n')
}

const framesBlock = (s: CrashSummary): string =>
  s.frames.length === 0
    ? '_No frames of our own code in this report._'
    : ['**Top frames** (our code, innermost first):', '```text', ...s.frames, '```'].join('\n')

const footer = (s: CrashSummary): string =>
  `**Full report** (the message, the steps before it, log lines, the reporter's note): [GlitchTip issue ${s.id}](${s.link}), sign-in needed.`

/** A new issue's body. */
export function renderIssueBody(s: CrashSummary): string {
  return [
    issueMarker(s.id, s.firstSeen),
    tableOf(s),
    '',
    framesBlock(s),
    '',
    footer(s),
    '',
    "<sub>Filed by the registry's crash bridge (registry/src/crash-issues.ts). Public here: the kind, the error's type, versions, counts and our own stack frames. Everything else stays in GlitchTip.</sub>"
  ].join('\n')
}

/** A comment on an issue: the crash seen again, or seen again after the issue was closed. */
export function renderComment(s: CrashSummary, why: 'again' | 'regression'): string {
  const head =
    why === 'regression'
      ? `**Regression**: GlitchTip saw this crash again after this issue was closed${s.release === '' ? '' : `, in \`${s.release}\``}. Reopened.`
      : `Seen again${s.release === '' ? '' : ` in \`${s.release}\``}.`
  return [head, '', tableOf(s), '', framesBlock(s), '', footer(s)].join('\n')
}
