import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createCrashIssues, crashIssuesFile, type CrashIssueEvent } from './crash-issues'
import { compareVersions, isPipelineVersion, isoOf, issueMarkerIn, versionIn } from './crash-issue-summary'
import { checkFilePrivacy, type FilePrivacy } from '../../src/main/file-privacy'
import { ciTellPass, emptyCiBook, readCiBook, type CiTellDeps } from './ci-tell'
import { COPILOT_DEFAULTS, ciWants, emptyBook, readBook, startTasks, taskText, type CopilotSettings, type CopilotWant } from './copilot-tasks'

/**
 * THE CRASH BRIDGE AS A JOB ON THE OWNER'S MAC: the fix flow's loop
 * (native/CRASH-ISSUES.md).
 *
 *   sweep  GlitchTip's unresolved crashes into GitHub issues (crash-issues.ts, with
 *          no webhook route), then tells the version manager's Cookrew card of each
 *          new issue and each regression, until it has heard.
 *   show   one crash's whole report, for whoever fixes it. Printed, never written
 *          anywhere: it is private.
 *   ship   after a release: the crash issues its commits name (Refs #N) get the
 *          release's milestone and are closed, and GlitchTip resolves each in the
 *          last release it was seen in.
 *
 * GlitchTip, GitHub, gh, cookrew and git all come in through CliDeps, so the
 * tests run it against stand-ins (crash-issues-main.ts wires the real ones).
 * Tokens are read from files only this user may read, and never printed.
 */

export interface CliSettings {
  readonly glitchtip: { readonly origin: string; readonly org: string; readonly project: string }
  /** The repository's issues, and the gh account whose token writes them (gh's active one if none). */
  readonly github: { readonly repo: string; readonly account?: string }
  /** Whom to tell, as whom: `cookrew --as <as> ask <to>`. None: nobody is told. */
  readonly notify?: { readonly as: string; readonly to: string }
  /**
   * Hand crash issues and a red dev/main CI to Copilot agent tasks (copilot-tasks.ts),
   * as the account active in <home>/gh (gh's config dir). None: off.
   */
  readonly copilot?: CopilotSettings
  /** Tell the agent whose change turned these branches' CI red (ci-tell.ts). None: off. */
  readonly ci?: { readonly branches: readonly string[] }
}

export interface CliDeps {
  /** The bridge's folder: config.json, the two token files, its book and the notices. */
  readonly home: string
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>
  /** Runs a program (gh, cookrew, git) with no shell between; never throws. */
  readonly run: (cmd: string, args: readonly string[]) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>
  readonly out: (line: string) => void
  readonly err: (line: string) => void
  readonly now: () => number
  /** How a person runs this tool, for the messages it sends (`node …/crash-issues.mjs`). */
  readonly self?: string
  /** GitHub's API read whole, logs too, with a token (scripts/ci-new-red.mjs · gh), and whose commit it is (ci-pushers.ts). */
  readonly ci?: { readonly api: (path: string, options: { log?: boolean; token: string }) => string; readonly who: CiTellDeps['who'] }
}

/** A crash issue the version manager has not heard of yet. */
export interface Notice {
  readonly kind: CrashIssueEvent['kind']
  readonly number: number
  readonly title: string
  readonly url: string
  readonly glitchtipId: number
  /** When the sweep first saw it (ISO). */
  readonly since: string
}

export const CLI_DEFAULTS = {
  origin: 'https://crash.cookrew.dev',
  org: 'cookrew',
  project: 'cookrew-desktop',
  repo: 'cookrew/cookrew-app'
} as const

/** At most this many notices wait; past it, the oldest go (their issues are on GitHub all the same). */
export const NOTICES_KEPT = 50
const READ_TOKEN_FILE = 'glitchtip-read.token'
const WRITE_TOKEN_FILE = 'glitchtip-write.token'
const NOTICES_FILE = 'notices.json'
const COPILOT_FILE = 'copilot.json'
const CI_FILE = 'ci-red.json'
const GITHUB_API = 'https://api.github.com'
const CALL_TIMEOUT_MS = 20_000
/** A dry run's stand-in for the number GitHub would give a new issue. */
const DRY_RUN_NUMBER = 1_000_000_000

const SLUG = /^[A-Za-z0-9_-]{1,64}$/
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

/** A failure the person can act on: its message is the whole story, said without a stack. */
class CliError extends Error {}

/** An HTTP answer other than 2xx. */
class HttpError extends Error {
  readonly status: number
  constructor(status: number, what: string) {
    super(`${what} answered ${status}`)
    this.status = status
  }
}

type Json = Record<string, unknown>
const obj = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const firstLine = (text: string): string => (text.trim().split('\n')[0] ?? '').slice(0, 200)

export function loadSettings(home: string): CliSettings {
  const file = path.join(home, 'config.json')
  let raw: Json = {}
  if (existsSync(file)) {
    try {
      raw = obj(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      throw new CliError(`${file} is not JSON`)
    }
  }
  const gt = obj(raw.glitchtip)
  const gh = obj(raw.github)
  const notify = obj(raw.notify)
  const text = (value: unknown, fallback = ''): string => (typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback)
  const origin = text(gt.origin, CLI_DEFAULTS.origin).replace(/\/+$/, '')
  let url: URL | null = null
  try {
    url = new URL(origin)
  } catch {
    url = null
  }
  if (url === null || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') {
    throw new CliError(`${file}: glitchtip.origin must be an https:// address`)
  }
  const org = text(gt.org, CLI_DEFAULTS.org)
  const project = text(gt.project, CLI_DEFAULTS.project)
  const repo = text(gh.repo, CLI_DEFAULTS.repo)
  if (!SLUG.test(org) || !SLUG.test(project)) throw new CliError(`${file}: glitchtip.org and glitchtip.project are slugs ([A-Za-z0-9_-])`)
  if (!REPO.test(repo)) throw new CliError(`${file}: github.repo is owner/name`)
  const account = text(gh.account)
  const as = text(notify.as)
  const to = text(notify.to)
  let copilot: CopilotSettings | undefined
  if (raw.copilot !== undefined) {
    const c = obj(raw.copilot)
    const count = (key: 'perDay' | 'perMonth'): number => {
      const v = c[key] ?? COPILOT_DEFAULTS[key]
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 1000) throw new CliError(`${file}: copilot.${key} is a whole number, 1 to 1000`)
      return v
    }
    const branches = c.branches === undefined ? COPILOT_DEFAULTS.branches : list(c.branches).map(str)
    const base = text(c.base, COPILOT_DEFAULTS.base)
    const branch = /^[A-Za-z0-9._/-]{1,100}$/
    if (!branch.test(base) || branches.some((b) => !branch.test(b))) throw new CliError(`${file}: copilot.base and copilot.branches are branch names`)
    const workflow = text(c.workflow, COPILOT_DEFAULTS.workflow)
    if (!/^[A-Za-z0-9._-]{1,100}\.ya?ml$/.test(workflow)) throw new CliError(`${file}: copilot.workflow is a workflow file name`)
    if (c.ci !== undefined && typeof c.ci !== 'boolean') throw new CliError(`${file}: copilot.ci is true or false`)
    copilot = { perDay: count('perDay'), perMonth: count('perMonth'), base, branches, workflow, ci: c.ci === true }
  }
  let ci: CliSettings['ci']
  if (raw.ci !== undefined) {
    const branches = obj(raw.ci).branches === undefined ? COPILOT_DEFAULTS.branches : list(obj(raw.ci).branches).map(str)
    if (branches.some((b) => !/^[A-Za-z0-9._/-]{1,100}$/.test(b))) throw new CliError(`${file}: ci.branches are branch names`)
    ci = { branches }
  }
  return {
    glitchtip: { origin, org, project },
    github: { repo, ...(account === '' ? {} : { account }) },
    ...(as === '' || to === '' ? {} : { notify: { as, to } }),
    ...(copilot === undefined ? {} : { copilot }),
    ...(ci === undefined ? {} : { ci })
  }
}

const keepPrivate = (file: string): string =>
  process.platform === 'win32' ? `leave only you, SYSTEM and Administrators in the Security settings of ${file}` : `chmod 600 ${file}`

/**
 * One token from a file only this user may read: never from a flag (`ps` shows
 * those) or the environment. Privacy is proven as the app proves its own keys
 * (file-privacy.ts): the mode bits on POSIX, the owner and access list on
 * Windows, where stat reports 0o666 for every writable file.
 */
const readToken = async (home: string, name: string): Promise<string> => {
  const file = path.join(home, name)
  let privacy: FilePrivacy
  try {
    privacy = await checkFilePrivacy(file)
  } catch {
    throw new CliError(`${file} is missing: put the GlitchTip API token there, then ${keepPrivate(file)}`)
  }
  if (privacy.open) throw new CliError(`${file} can be read by others (${privacy.why}): ${keepPrivate(file)}`)
  const token = readFileSync(file, 'utf8').trim()
  if (token === '' || /\s/.test(token)) throw new CliError(`${file} does not hold one token`)
  return token
}

/** The token gh keeps for the account (in the login keychain), asked for each run and never kept. */
const githubToken = async (s: CliSettings, deps: CliDeps): Promise<string> => {
  const args = s.github.account === undefined ? ['auth', 'token'] : ['auth', 'token', '-u', s.github.account]
  const r = await deps.run('gh', args)
  const token = r.stdout.trim()
  if (r.code !== 0 || token === '' || /\s/.test(token)) {
    throw new CliError(`gh ${args.join(' ')} gave no token (exit ${r.code}${r.stderr.trim() === '' ? '' : `: ${firstLine(r.stderr)}`}): gh auth login`)
  }
  return token
}

/** What was pending, then what is new, once per issue and kind; the newest NOTICES_KEPT. */
export function mergeNotices(pending: readonly Notice[], events: readonly CrashIssueEvent[], at: string): Notice[] {
  const key = (n: { readonly kind: string; readonly number: number }): string => `${n.kind}#${n.number}`
  const all: Notice[] = [...pending]
  const seen = new Set(all.map(key))
  for (const e of events) {
    if (seen.has(key(e))) continue
    seen.add(key(e))
    all.push({ kind: e.kind, number: e.number, title: e.title, url: e.url, glitchtipId: e.glitchtipId, since: at })
  }
  return all.slice(-NOTICES_KEPT)
}

/** Sends each notice; what was not delivered is left, in order. */
export async function deliverNotices(pending: readonly Notice[], send: (notice: Notice) => Promise<boolean>): Promise<Notice[]> {
  const left: Notice[] = []
  for (const notice of pending) {
    let sent = false
    try {
      sent = await send(notice)
    } catch {
      sent = false
    }
    if (!sent) left.push(notice)
  }
  return left
}

const readNotices = (home: string): Notice[] => {
  let raw: unknown = []
  try {
    raw = JSON.parse(readFileSync(path.join(home, NOTICES_FILE), 'utf8'))
  } catch {
    return []
  }
  return list(raw)
    .map(obj)
    .filter((n) => (n.kind === 'filed' || n.kind === 'regression') && Number.isSafeInteger(n.number) && Number(n.number) > 0)
    .map((n) => ({
      kind: n.kind as Notice['kind'],
      number: Number(n.number),
      title: str(n.title),
      url: str(n.url),
      glitchtipId: Number.isSafeInteger(n.glitchtipId) ? Number(n.glitchtipId) : 0,
      since: str(n.since)
    }))
}

const writeNotices = (home: string, notices: readonly Notice[]): void => {
  mkdirSync(home, { recursive: true })
  const file = path.join(home, NOTICES_FILE)
  writeFileSync(`${file}.tmp`, `${JSON.stringify(notices, null, 2)}\n`, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

/**
 * The issues a release's commit messages name with `Refs #N` (also `Refs: #3, #4`
 * and `Refs #15 and #16`), ascending. `Fixes #N` is left out on purpose: GitHub
 * would close a crash issue as the commit lands on main, before its release.
 */
export function refsIn(text: string): number[] {
  const found = new Set<number>()
  for (const match of text.matchAll(/\brefs\b\s*:?\s*(#\d{1,9}(?:\s*(?:,|&|\band\b)?\s*#\d{1,9})*)/gi)) {
    for (const n of (match[1] ?? '').matchAll(/#(\d{1,9})/g)) {
      const number = Number(n[1])
      if (number > 0) found.add(number)
    }
  }
  return [...found].sort((a, b) => a - b)
}

/** `0.7.6` from v0.7.6, cookrew@0.7.6 or 0.7.6. A preview is no release. */
const releaseVersion = (text: string | undefined): string => {
  const match = /^(?:v|cookrew@)?(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec((text ?? '').trim())
  if (match === null) throw new CliError(`ship takes a release's version (0.7.6), not ${JSON.stringify(text ?? '')}`)
  return match[1] ?? ''
}

/** GlitchTip's or GitHub's API, with a token; anything but 2xx throws HttpError (it never says the token). */
const call = async (
  deps: CliDeps,
  url: string,
  o: { readonly token: string; readonly method?: string; readonly body?: unknown; readonly github?: boolean }
): Promise<unknown> => {
  const method = o.method ?? 'GET'
  const headers: Record<string, string> = { authorization: `Bearer ${o.token}`, accept: o.github ? 'application/vnd.github+json' : 'application/json' }
  if (o.github) {
    headers['x-github-api-version'] = '2022-11-28'
    headers['user-agent'] = 'cookrew-crash-bridge'
  }
  if (o.body !== undefined) headers['content-type'] = 'application/json'
  const response = await deps.fetch(url, {
    method,
    headers,
    ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
  })
  if (!response.ok) throw new HttpError(response.status, `${method} ${new URL(url).pathname}`)
  return response.json()
}

/**
 * A dry run's fetch: reads go through; writes are said and answered with a stand-in
 * (a new issue gets DRY_RUN_NUMBER + n), so the bridge's logic runs to its end.
 */
const dryFetch = (deps: CliDeps): CliDeps['fetch'] => {
  let made = 0
  return async (url, init) => {
    const method = (init.method ?? 'GET').toUpperCase()
    if (method === 'GET' || method === 'HEAD') return deps.fetch(url, init)
    let body: Json = {}
    try {
      body = typeof init.body === 'string' ? obj(JSON.parse(init.body)) : {}
    } catch {
      body = {}
    }
    const where = new URL(url).pathname
    deps.out(`[dry-run] ${method} ${where}${typeof body.title === 'string' ? ` ${body.title}` : ''}`)
    const isNew = method === 'POST' && where.endsWith('/issues')
    if (isNew) made += 1
    return new Response(JSON.stringify(isNew ? { number: DRY_RUN_NUMBER + made } : {}), {
      status: isNew ? 201 : 200,
      headers: { 'content-type': 'application/json' }
    })
  }
}

/** What the version manager is told: the issue, how to read the whole report, and the flow's next steps. */
const noticeText = (n: Notice, self: string): string =>
  [
    n.kind === 'filed'
      ? `New crash issue #${n.number}: ${n.title}`
      : `Crash issue #${n.number} is back after its fix (regression, reopened): ${n.title}`,
    `${n.url} (GlitchTip issue ${n.glitchtipId}; first told ${n.since})`,
    `The whole report (private, read it on this Mac only): ${self} show ${n.number}`,
    `To fix: a test that fails first, then the fix, in commits that say "Refs #${n.number}". After the release that carries it: ${self} ship <version>.`,
    'The flow: native/CRASH-ISSUES.md'
  ].join('\n')

/** Tells of what is new and of what is still pending; keeps what was not delivered for the next sweep. */
const tell = async (s: CliSettings, deps: CliDeps, events: readonly CrashIssueEvent[], dryRun: boolean): Promise<void> => {
  const notify = s.notify
  if (notify === undefined) {
    for (const e of events) deps.out(`${e.kind} #${e.number} ${e.url} (nobody is told: config.json has no notify)`)
    return
  }
  const pending = mergeNotices(readNotices(deps.home), events, new Date(deps.now()).toISOString())
  const self = deps.self ?? 'crash-issues'
  if (dryRun) {
    for (const n of pending) deps.out(`[dry-run] would tell ${notify.to}: ${firstLine(noticeText(n, self))}`)
    return
  }
  // The owner typing in that card refuses every message alike: the rest wait for the next sweep.
  let refused = false
  // The card is gone for good: the person is told once in its place, and nothing waits for it.
  const orphaned: Notice[] = []
  const left = await deliverNotices(pending, async (n) => {
    if (refused) return false
    const r = await deps.run('cookrew', ['--as', notify.as, 'ask', notify.to, '--no-wait', noticeText(n, self)])
    if (r.code === 0) {
      deps.out(`told ${notify.to} of #${n.number}`)
      return true
    }
    if (/not found in any workspace/i.test(r.stderr)) {
      orphaned.push(n)
      return true
    }
    deps.err(`could not tell ${notify.to} of #${n.number} (exit ${r.code}: ${firstLine(r.stderr) || firstLine(r.stdout)}): next sweep`)
    if (/composing/i.test(r.stderr)) refused = true
    return false
  })
  if (orphaned.length > 0) {
    const names = orphaned.map((n) => `#${n.number}`).join(' ')
    deps.out(`${notify.to} is no agent any more: ${names} go to the person`)
    // Not shown: nobody has heard of them, so they wait.
    if (!(await notePerson(deps, `${orphaned.length} crash ${orphaned.length === 1 ? 'issue waits' : 'issues wait'} on GitHub (${names}); the agent they were told to is gone`))) left.push(...orphaned)
  }
  writeNotices(deps.home, left)
}

/** One desktop notification, from the system: `cookrew notify` is the Orch's alone, and this job has no pane. false: not shown. */
const notePerson = async (deps: CliDeps, text: string): Promise<boolean> => {
  const script = ['on run argv', 'display notification (item 1 of argv) with title "Cookrew"', 'end run']
  const r = await deps.run('osascript', [...script.flatMap((line) => ['-e', line]), text])
  if (r.code !== 0) deps.err(`could not notify: ${firstLine(r.stderr) || firstLine(r.stdout)}`)
  return r.code === 0
}

/** After the sweep: a test that went red goes back to the agent whose change it came with. Never fails the sweep. */
const ciPass = async (s: CliSettings, branches: readonly string[], deps: CliDeps, ghTok: string, dryRun: boolean): Promise<void> => {
  const reads = deps.ci
  if (reads === undefined) return
  const file = path.join(deps.home, CI_FILE)
  try {
    await ciTellPass(s.github.repo, branches, existsSync(file) ? readCiBook(readFileSync(file, 'utf8')) : emptyCiBook(), {
      api: (where, options) => reads.api(where, { ...options, token: ghTok }),
      who: reads.who,
      tell: async (card, key, text) => {
        if (dryRun) {
          deps.out(`[dry-run] would tell ${card}:\n${text}`)
          return true
        }
        const r = await deps.run('cookrew', ['tell', card, '--key', key, text])
        if (r.code !== 0) deps.err(`cookrew tell: exit ${r.code} (${firstLine(r.stderr) || firstLine(r.stdout)})`)
        return r.code === 0
      },
      note: async (text) => {
        if (!dryRun) return notePerson(deps, text)
        deps.out(`[dry-run] would notify: ${text}`)
        return true
      },
      save: (book) => {
        if (dryRun) return
        writeFileSync(`${file}.tmp`, `${JSON.stringify(book)}\n`, { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
      },
      now: deps.now,
      say: deps.out
    })
  } catch (error) {
    deps.err(`[ci] could not read the runs: ${error instanceof Error ? firstLine(error.message) : String(error)} (next sweep)`)
  }
}

/**
 * After the sweep: a red CI becomes an issue, and new crash issues, regressions and
 * that issue become Copilot agent tasks (copilot-tasks.ts), within the caps. A failure
 * here is said and left for the next sweep; it never fails the sweep.
 */
const copilotPass = async (
  s: CliSettings,
  c: CopilotSettings,
  deps: CliDeps,
  ghTok: string,
  events: readonly CrashIssueEvent[],
  fetch: CliDeps['fetch'],
  dryRun: boolean
): Promise<void> => {
  const file = path.join(deps.home, COPILOT_FILE)
  let book = existsSync(file) ? readBook(readFileSync(file, 'utf8')) : emptyBook()
  const say = (line: string): void => deps.out(line)
  const day = new Date(deps.now()).toISOString().slice(0, 10)
  const wants: CopilotWant[] = events.map((e) =>
    e.kind === 'filed'
      ? { key: `crash:#${e.number}`, kind: 'crash', number: e.number, title: e.title, url: e.url }
      : { key: `regression:#${e.number}:${day}`, kind: 'regression', number: e.number, title: e.title, url: e.url }
  )
  try {
    const repoApi = `${GITHUB_API}/repos/${s.github.repo}`
    const ci = await ciWants({
      gh: (pathname, method = 'GET', body) => call({ ...deps, fetch }, `${repoApi}${pathname}`, { token: ghTok, github: true, method, ...(body === undefined ? {} : { body }) }),
      repo: s.github.repo,
      s: c,
      book,
      say
    })
    book = ci.book
    wants.push(...ci.wants)
  } catch (error) {
    deps.err(`[ci] could not read CI: ${error instanceof Error ? error.message : String(error)} (next sweep)`)
  }
  const taskFile = path.join(deps.home, 'copilot-task.md')
  book = await startTasks({
    wants,
    book,
    s: c,
    now: deps.now(),
    dryRun,
    say,
    start: async (want) => {
      writeFileSync(taskFile, `${taskText(want, s.github.repo, c.base)}\n`, { mode: 0o600 })
      try {
        const r = await deps.run('env', [
          `GH_CONFIG_DIR=${path.join(deps.home, 'gh')}`,
          'gh', 'agent-task', 'create', '-R', s.github.repo, '--base', c.base, '-F', taskFile
        ])
        if (r.code !== 0) {
          deps.err(`gh agent-task create for #${want.number}: exit ${r.code} (${firstLine(r.stderr) || firstLine(r.stdout)})`)
          return null
        }
        return firstLine(r.stdout) || 'started'
      } finally {
        rmSync(taskFile, { force: true })
      }
    }
  })
  if (dryRun) return
  writeFileSync(`${file}.tmp`, `${JSON.stringify(book, null, 2)}\n`, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

const sweepCommand = async (s: CliSettings, deps: CliDeps, dryRun: boolean): Promise<number> => {
  const readTok = await readToken(deps.home, READ_TOKEN_FILE)
  const ghTok = await githubToken(s, deps)
  const events: CrashIssueEvent[] = []
  // A dry run works on a copy of the book, so nothing of the bridge's is written.
  const scratch = dryRun ? mkdtempSync(path.join(tmpdir(), 'crash-bridge-dry-')) : null
  try {
    if (scratch !== null && existsSync(crashIssuesFile(deps.home))) copyFileSync(crashIssuesFile(deps.home), crashIssuesFile(scratch))
    if (scratch === null) mkdirSync(deps.home, { recursive: true })
    const bridge = createCrashIssues({
      glitchtip: { ...s.glitchtip, token: readTok },
      github: { repo: s.github.repo, token: ghTok },
      dataDir: scratch ?? deps.home,
      fetch: scratch === null ? deps.fetch : dryFetch(deps),
      note: (message) => deps.err(message),
      onIssue: (event) => events.push(event)
    })
    await bridge.sweep()
    await tell(s, deps, events, dryRun)
    if (s.copilot !== undefined) await copilotPass(s, s.copilot, deps, ghTok, events, scratch === null ? deps.fetch : dryFetch(deps), dryRun)
    if (s.ci !== undefined) await ciPass(s, s.ci.branches, deps, ghTok, dryRun)
    return bridge.failures() > 0 ? 1 : 0
  } finally {
    if (scratch !== null) rmSync(scratch, { recursive: true, force: true })
  }
}

const indent = (text: string, by = '  '): string[] => text.split('\n').map((line) => `${by}${line}`)

const releaseOf = (value: unknown): string => str(obj(value).version) || str(obj(value).shortVersion) || '?'

const frameText = (frame: Json): string => {
  const fn = str(frame.function) || '?'
  const file = str(frame.filename) || str(frame.abs_path) || str(frame.absPath) || str(frame.module) || '?'
  const line = frame.lineno ?? frame.lineNo
  const ours = frame.in_app === true || frame.inApp === true
  return `${fn} (${file}${typeof line === 'number' ? `:${line}` : ''})${ours ? '' : ' [library]'}`
}

/** The whole report as GlitchTip keeps it: for a person (or an agent) fixing the crash. */
const reportLines = (s: CliSettings, id: number, issue: Json, event: Json): string[] => {
  const page = `${s.glitchtip.origin}/${s.glitchtip.org}/issues/${id}`
  const lines = [
    'PRIVATE: the whole crash report, for whoever fixes it. Never paste any of it into GitHub, a commit,',
    'a pull request or a chat others read: the public issue has the summary, and links here.',
    '',
    `GlitchTip issue ${id}: ${str(issue.title)}`,
    `  ${page}`,
    `  ${str(issue.status) || '?'}, ${String(issue.count ?? '?')} events; first seen ${isoOf(issue.firstSeen) || '?'} in ${releaseOf(issue.firstRelease)}, last seen ${isoOf(issue.lastSeen) || '?'} in ${releaseOf(issue.lastRelease)}`
  ]
  const tags = list(event.tags)
    .map(obj)
    .filter((t) => typeof t.key === 'string')
    .map((t) => `${str(t.key)}=${str(t.value)}`)
  if (tags.length > 0) lines.push(`  tags: ${tags.join(' ')}`)
  const entries = list(event.entries).map(obj)
  const message = obj(entries.find((e) => e.type === 'message')?.data)
  const said = str(message.formatted) || str(message.message) || str(event.message)
  if (said !== '') lines.push('', 'Message:', ...indent(said))
  // Sentry lists a chain's cause first: the exception thrown last is shown first.
  const exceptions = list(obj(entries.find((e) => e.type === 'exception')?.data).values).map(obj).reverse()
  exceptions.forEach((value, i) => {
    lines.push('', `${i === 0 ? 'Exception' : 'Caused by'}: ${str(value.type) || '?'}${str(value.value) === '' ? '' : `: ${str(value.value)}`}`)
    const frames = list(obj(value.stacktrace).frames).map(obj).reverse()
    if (frames.length > 0) lines.push('  frames, innermost first:', ...frames.map((f) => `    ${frameText(f)}`))
  })
  const steps = list(obj(entries.find((e) => e.type === 'breadcrumbs')?.data).values).map(obj)
  if (steps.length > 0) {
    lines.push('', 'Steps before it, oldest first:')
    for (const step of steps) {
      const data = obj(step.data)
      lines.push(`  ${str(step.timestamp)}  ${str(step.category)}  ${str(step.message)}${Object.keys(data).length === 0 ? '' : ` ${JSON.stringify(data)}`}`)
    }
  }
  // GlitchTip drops envelope attachments: the log tail and a Go stack ride in the event's extra (core/crash · send.go).
  const extra = { ...obj(event.context), ...obj(event.extra) }
  for (const [key, value] of Object.entries(extra)) {
    lines.push('', `${key}:`, ...indent(typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
  }
  const note = str(obj(event.userReport).comments)
  if (note !== '') lines.push('', "The reporter's note:", ...indent(note))
  return lines
}

/** `show #12` (a crash issue on GitHub), `show 12`, or `show gt:7` (GlitchTip's issue 7). */
const showCommand = async (s: CliSettings, deps: CliDeps, target: string | undefined): Promise<number> => {
  const byGlitchtip = /^gt:(\d{1,12})$/i.exec(target ?? '')
  const byGithub = /^#?(\d{1,9})$/.exec(target ?? '')
  if (byGlitchtip === null && byGithub === null) throw new CliError('show takes #N (a crash issue on GitHub) or gt:N (an issue in GlitchTip)')
  const readTok = await readToken(deps.home, READ_TOKEN_FILE)
  let id = Number(byGlitchtip?.[1] ?? 0)
  let firstSeen = ''
  if (byGithub !== null) {
    const number = byGithub[1] ?? ''
    const issue = obj(await call(deps, `${GITHUB_API}/repos/${s.github.repo}/issues/${number}`, { token: await githubToken(s, deps), github: true }))
    const marker = issueMarkerIn(issue.body)
    if (marker === null) throw new CliError(`#${number} has no GlitchTip marker: not an issue the crash bridge filed`)
    id = marker.id
    firstSeen = marker.firstSeen
  }
  const base = `${s.glitchtip.origin}/api/0/issues/${id}`
  const issue = obj(await call(deps, `${base}/`, { token: readTok }))
  const seen = isoOf(issue.firstSeen)
  if (firstSeen !== '' && seen !== '' && seen !== firstSeen) {
    throw new CliError(`GlitchTip issue ${id} is another crash now (first seen ${seen}; the GitHub issue's was ${firstSeen}): GlitchTip was started over`)
  }
  const event = obj(await call(deps, `${base}/events/latest/`, { token: readTok }))
  for (const line of reportLines(s, id, issue, event)) deps.out(line)
  return 0
}

interface ShipArgs {
  readonly version: string
  /** --issues; null: the ones the release's commits name (Refs #N). */
  readonly issues: readonly number[] | null
  readonly repoDir: string
  readonly dryRun: boolean
}

/** The issues the commits between the release before and this one name (Refs #N). */
const refsFromGit = async (deps: CliDeps, dir: string, version: string): Promise<number[]> => {
  const tags = await deps.run('git', ['-C', dir, 'tag', '--list', 'v*', '--sort=-v:refname'])
  if (tags.code !== 0) throw new CliError(`git tag in ${dir} failed (${firstLine(tags.stderr)}): or name the issues with --issues 12,14`)
  const want = `v${version}`
  const shipped = versionIn(want)
  const releases = tags.stdout
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(t))
  if (shipped === null || !releases.includes(want)) throw new CliError(`${dir} has no tag ${want}: git fetch --tags, or name the issues with --issues 12,14`)
  const before = releases
    .map((tag) => ({ tag, v: versionIn(tag) }))
    .filter((x) => x.v !== null && compareVersions(x.v, shipped) < 0)
    .sort((a, b) => compareVersions(b.v ?? [0, 0, 0, ''], a.v ?? [0, 0, 0, '']))[0]
  const range = before === undefined ? want : `${before.tag}..${want}`
  const log = await deps.run('git', ['-C', dir, 'log', range, '--format=%B%x00'])
  if (log.code !== 0) throw new CliError(`git log ${range} in ${dir} failed (${firstLine(log.stderr)})`)
  const found = refsIn(log.stdout)
  deps.out(`${range} names ${found.length === 0 ? 'no issue' : found.map((n) => `#${n}`).join(' ')} (Refs #N)`)
  return found
}

const shipComment = (release: string, id: number, last: string, pipeline: boolean): string =>
  [
    `Fixed in \`${release}\`.`,
    '',
    ...(pipeline ? [] : [`It was last seen in \`${last}\`, not a release build (the release pipeline did not make it), so that does not count against the fix.`, '']),
    `GlitchTip issue ${id} is resolved in \`${last}\`, the last release it was seen in. The same crash from \`${release}\` or later reopens this issue as a regression; one from an older release (someone not updated yet) does not.`,
    '',
    "<sub>Closed by the crash bridge's `ship` (registry/src/crash-issues-cli.ts).</sub>"
  ].join('\n')

/** After a release: each crash issue it fixed gets the milestone, a comment, and is closed; GlitchTip resolves it. */
const shipCommand = async (s: CliSettings, deps: CliDeps, a: ShipArgs): Promise<number> => {
  const release = `cookrew@${a.version}`
  const shipped = versionIn(a.version)
  const numbers = a.issues ?? (await refsFromGit(deps, a.repoDir, a.version))
  if (numbers.length === 0 || shipped === null) {
    deps.out(`no issues named for ${release}: nothing to close`)
    return 0
  }
  const ghTok = await githubToken(s, deps)
  const readTok = await readToken(deps.home, READ_TOKEN_FILE)
  const writeTok = a.dryRun ? '' : await readToken(deps.home, WRITE_TOKEN_FILE)
  const repoApi = `${GITHUB_API}/repos/${s.github.repo}`
  const gh = (pathname: string, method = 'GET', body?: unknown): Promise<unknown> =>
    call(deps, `${repoApi}${pathname}`, { token: ghTok, github: true, method, ...(body === undefined ? {} : { body }) })
  let milestone: number | null = null
  const milestoneNumber = async (): Promise<number> => {
    if (milestone !== null) return milestone
    const all = list(await gh('/milestones?state=all&per_page=100')).map(obj)
    const made = all.find((m) => m.title === a.version) ?? obj(await gh('/milestones', 'POST', { title: a.version }))
    const number = Number(made.number)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`GitHub gave milestone ${a.version} no number`)
    milestone = number
    return number
  }
  let look = 0
  for (const number of numbers) {
    try {
      const issue = obj(await gh(`/issues/${number}`))
      const labels = list(issue.labels).map((l) => str(obj(l).name))
      const marker = issueMarkerIn(issue.body)
      if (issue.pull_request !== undefined || !labels.includes('crash') || marker === null) {
        deps.out(`#${number}: not a crash issue, left alone`)
        continue
      }
      if (issue.state === 'closed') {
        deps.out(`#${number}: closed already, left alone`)
        continue
      }
      const gtIssue = obj(await call(deps, `${s.glitchtip.origin}/api/0/issues/${marker.id}/`, { token: readTok }))
      const seen = isoOf(gtIssue.firstSeen)
      if (marker.firstSeen !== '' && seen !== '' && seen !== marker.firstSeen) {
        look += 1
        deps.out(`#${number}: GlitchTip issue ${marker.id} is another crash now (GlitchTip was started over): left open, look at it`)
        continue
      }
      const last = releaseOf(gtIssue.lastRelease)
      const lastVersion = versionIn(last)
      // A build the release pipeline did not make (a lane's demo copy: #141) is no evidence the fix failed.
      const pipeline = isPipelineVersion(last)
      if (last === '?') {
        look += 1
        deps.out(`#${number}: GlitchTip names no release it was last seen in: left open, look at it`)
        continue
      }
      if (!pipeline || lastVersion === null) {
        deps.out(`#${number}: last seen in ${last}, not a release build: it does not count against ${release}`)
      } else if (compareVersions(lastVersion, shipped) >= 0) {
        look += 1
        deps.out(`#${number}: GlitchTip saw it in ${last} already, at or after ${release}: the fix may not hold, left open; look at it`)
        continue
      }
      if (a.dryRun) {
        deps.out(`[dry-run] #${number}: would set milestone ${a.version}, comment, close it as completed, and resolve GlitchTip issue ${marker.id} in ${last}`)
        continue
      }
      // GlitchTip first: from here an event from any release but `last` reopens it there, and the sweep
      // reopens the GitHub issue only for one from this release or later (crash-issues.ts · the milestone).
      await call(deps, `${s.glitchtip.origin}/api/0/issues/${marker.id}/`, {
        token: writeTok,
        method: 'PUT',
        body: { status: 'resolved', statusDetails: { inRelease: last } }
      })
      const m = await milestoneNumber()
      await gh(`/issues/${number}/comments`, 'POST', { body: shipComment(release, marker.id, last, pipeline) })
      await gh(`/issues/${number}`, 'PATCH', { state: 'closed', state_reason: 'completed', milestone: m })
      deps.out(`#${number}: closed in ${release}; GlitchTip issue ${marker.id} resolved in ${last}`)
    } catch (error) {
      look += 1
      deps.err(`#${number}: ${error instanceof Error ? error.message : 'failed'}; look at it`)
    }
  }
  return look > 0 ? 2 : 0
}

const parseShip = (args: readonly string[]): ShipArgs => {
  let version: string | undefined
  let issues: number[] | null = null
  let repoDir = process.cwd()
  let dryRun = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--issues') {
      const parts = (args[++i] ?? '').split(',').map((p) => p.trim().replace(/^#/, ''))
      if (parts.some((p) => !/^\d{1,9}$/.test(p))) throw new CliError('--issues takes issue numbers: --issues 12,14')
      issues = [...new Set(parts.map(Number))].sort((x, y) => x - y)
    } else if (arg === '--repo-dir') {
      const dir = args[++i]
      if (dir === undefined || dir === '') throw new CliError('--repo-dir takes the repository folder')
      repoDir = dir
    } else if (version === undefined && !arg.startsWith('-')) {
      version = arg
    } else {
      throw new CliError(`ship does not take ${JSON.stringify(arg)}`)
    }
  }
  return { version: releaseVersion(version), issues, repoDir, dryRun }
}

const usage = (home: string): string[] => [
  "crash-issues: the crash bridge on the owner's Mac (native/CRASH-ISSUES.md)",
  '  sweep [--dry-run]            GlitchTip crashes into GitHub issues; tell the version manager',
  "  show <#N | gt:N>             one crash's whole report (private: never paste it anywhere public)",
  '  ship <version> [--issues 12,14] [--repo-dir DIR] [--dry-run]',
  '                               after a release: its crash issues (Refs #N) closed, resolved in GlitchTip',
  `  settings: ${path.join(home, 'config.json')}; tokens: ${READ_TOKEN_FILE}, ${WRITE_TOKEN_FILE} there (chmod 600)`
]

/** 0: done. 1: could not run (settings, tokens, GlitchTip or GitHub). 2: done, and something needs a person's look. */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const [command, ...rest] = argv
  try {
    if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
      for (const line of usage(deps.home)) deps.out(line)
      return command === undefined ? 1 : 0
    }
    const settings = loadSettings(deps.home)
    if (command === 'sweep') {
      const odd = rest.find((arg) => arg !== '--dry-run')
      if (odd !== undefined) throw new CliError(`sweep does not take ${JSON.stringify(odd)}`)
      return await sweepCommand(settings, deps, rest.includes('--dry-run'))
    }
    if (command === 'show') return await showCommand(settings, deps, rest[0])
    if (command === 'ship') return await shipCommand(settings, deps, parseShip(rest))
    throw new CliError(`no command ${JSON.stringify(command)}: sweep, show or ship (help says more)`)
  } catch (error) {
    deps.err(error instanceof CliError ? error.message : `failed: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}
