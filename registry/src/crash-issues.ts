import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { json, readJsonBody } from './http'
import { compareVersions, isPipelineVersion, isoOf, issueMarker, publicSummary, renderComment, renderIssueBody, versionIn } from './crash-issue-summary'

/**
 * CRASHES INTO GITHUB ISSUES — GlitchTip groups crash reports by fingerprint
 * into its own issues; this files each one as ONE public GitHub issue (label
 * `crash`), and comments on it or reopens it when the crash comes back.
 *
 * TWO WAYS IN, ONE WAY THROUGH:
 *   - POST /v1/crash-alerts/<secret> — GlitchTip's webhook alert (a "General
 *     Webhook" recipient on a project alert). GlitchTip signs nothing, so the
 *     URL's secret is the whole of the check, and the alert's words are not
 *     trusted: only the issue ids in its links are taken, and only links to
 *     the configured GlitchTip and organization.
 *   - sweep() — every few minutes (main.ts): GlitchTip's unresolved issues,
 *     newest first. GlitchTip alerts on an issue ONCE per alert rule
 *     (apps/alerts/tasks.py excludes issues already notified), so a crash that
 *     comes back after its fix — GlitchTip reopens its issue itself — is only
 *     ever found here; so is an issue past MAX_ISSUES_PER_ALERT, or one alerted
 *     while this registry was down (GlitchTip does not retry).
 *   Both put GlitchTip issue ids on one queue, worked one at a time: an id is
 *   read back from GlitchTip's API with a read-only token, summarized for the
 *   public (crash-issue-summary.ts), and then
 *     - unknown: the crash-labelled issue carrying its marker is adopted (this
 *       file was lost), else a new issue is filed;
 *     - known and open: a comment when there is news (a new version, or twice
 *       the events since the last word), else nothing;
 *     - known and closed (not "not planned"), seen again since, from the
 *       version its milestone names (the fix's) or a later one: reopened,
 *       labelled `regression`, and said so. From an older version: left closed.
 *
 * Which GitHub issue belongs to which GlitchTip issue is <data>/crash-issues.json.
 * Nothing secret is written there or in an issue: the tokens and the webhook's
 * secret come from the environment (main.ts) and leave only in their own
 * Authorization headers.
 */

export const CRASH_ALERT_ROUTE = '/v1/crash-alerts/'

/** An alert is a few issues' titles and links. */
const BODY_LIMIT = 64 * 1024
/** Ids waiting, at most: a leaked secret cannot make the queue a flood. */
const QUEUE_MAX = 100
/** Ids taken from one alert. */
const IDS_PER_ALERT = 50
/** Pages of crash-labelled issues read to find a lost marker (100 a page). */
const ADOPT_PAGES = 5
const CALL_TIMEOUT_MS = 15_000
const SECRET_SHAPE = /^[A-Za-z0-9_-]{32,128}$/

export interface CrashIssuesConfig {
  /**
   * The webhook URL's last part: 32+ characters of [A-Za-z0-9_-]. None: no
   * route at all, only the sweep (the bridge as a job on a machine GlitchTip
   * cannot call: crash-issues-cli.ts).
   */
  readonly secret?: string
  /**
   * GlitchTip's origin (GLITCHTIP_DOMAIN), its organization's slug, an API token
   * with event:read, and the one project whose crashes are filed (its slug).
   * No project: every project in the organization, a smoke test's included.
   */
  readonly glitchtip: { readonly origin: string; readonly org: string; readonly token: string; readonly project?: string }
  /** owner/name, and a token that may write that repository's issues and nothing else. */
  readonly github: { readonly repo: string; readonly token: string; readonly api?: string }
  readonly dataDir: string
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
  readonly note?: (message: string) => void
  /** Told of each issue filed and each regression reopened: what someone has to act on. */
  readonly onIssue?: (event: CrashIssueEvent) => void
}

/** A crash issue someone has to act on: just filed, or reopened as a regression. */
export interface CrashIssueEvent {
  readonly kind: 'filed' | 'regression'
  readonly number: number
  readonly title: string
  readonly url: string
  readonly glitchtipId: number
}

export interface CrashIssues {
  readonly handle: (request: IncomingMessage, response: ServerResponse, pathname: string) => boolean
  /** Reads GlitchTip's unresolved issues and queues what changed; resolves when the queue is empty. */
  readonly sweep: () => Promise<void>
  /** Resolves once everything queued so far has been worked. */
  readonly idle: () => Promise<void>
  /** How many syncs and sweeps have failed so far (each is noted): a job's exit code reads it. */
  readonly failures: () => number
}

interface Known {
  /** The GitHub issue, or null: GlitchTip's issue is no crash to file (a user report). */
  readonly number: number | null
  /** When GlitchTip first saw it: the id names this issue only while this holds. */
  readonly firstSeen: string
  readonly lastSeen: string
  readonly count: number
  readonly release: string
}

/** A GitHub answer other than 2xx, by its status. */
class GitHubError extends Error {
  readonly status: number
  constructor(status: number, what: string) {
    super(`GitHub answered ${status} for ${what}`)
    this.status = status
  }
}

interface Book {
  readonly schema: 1
  readonly issues: Readonly<Record<string, Known>>
}

export const crashIssuesFile = (dataDir: string): string => path.join(dataDir, 'crash-issues.json')

/**
 * The bridge's settings, from the environment only (a flag would show in `ps`):
 * an EnvironmentFile readable by root alone (registry/deploy). All five, or no
 * bridge. `missing` names what was not set, never a value.
 */
export const CRASH_ISSUES_ENV = {
  secret: 'CRASH_ALERT_SECRET',
  origin: 'CRASH_GLITCHTIP_ORIGIN',
  org: 'CRASH_GLITCHTIP_ORG',
  glitchtipToken: 'CRASH_GLITCHTIP_TOKEN',
  project: 'CRASH_GLITCHTIP_PROJECT',
  githubToken: 'CRASH_GITHUB_TOKEN',
  repo: 'CRASH_GITHUB_REPO',
  sweepMinutes: 'CRASH_SWEEP_MINUTES'
} as const

export const CRASH_ISSUES_REPO = 'cookrew/cookrew-app'
export const CRASH_SWEEP_MINUTES = 10

export function readCrashIssuesEnv(
  env: Readonly<Record<string, string | undefined>>,
  dataDir: string
): { readonly config: CrashIssuesConfig | null; readonly missing: readonly string[]; readonly sweepMinutes: number } {
  const need = [CRASH_ISSUES_ENV.secret, CRASH_ISSUES_ENV.origin, CRASH_ISSUES_ENV.org, CRASH_ISSUES_ENV.glitchtipToken, CRASH_ISSUES_ENV.githubToken]
  const missing = need.filter((name) => (env[name] ?? '').trim() === '')
  const minutes = Number(env[CRASH_ISSUES_ENV.sweepMinutes] ?? CRASH_SWEEP_MINUTES)
  const sweepMinutes = Number.isFinite(minutes) && minutes >= 1 ? Math.min(minutes, 24 * 60) : CRASH_SWEEP_MINUTES
  if (missing.length > 0) return { config: null, missing, sweepMinutes }
  const value = (name: string): string => (env[name] ?? '').trim()
  const project = value(CRASH_ISSUES_ENV.project)
  return {
    config: {
      secret: value(CRASH_ISSUES_ENV.secret),
      glitchtip: {
        origin: value(CRASH_ISSUES_ENV.origin),
        org: value(CRASH_ISSUES_ENV.org),
        token: value(CRASH_ISSUES_ENV.glitchtipToken),
        ...(project === '' ? {} : { project })
      },
      github: { repo: value(CRASH_ISSUES_ENV.repo) || CRASH_ISSUES_REPO, token: value(CRASH_ISSUES_ENV.githubToken) },
      dataDir
    },
    missing,
    sweepMinutes
  }
}

const obj = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const loadBook = (file: string): Book => {
  try {
    const parsed = obj(JSON.parse(readFileSync(file, 'utf8')))
    const issues = Object.fromEntries(
      Object.entries(obj(parsed.issues))
        .filter(([id]) => /^\d{1,12}$/.test(id))
        .map(([id, raw]) => {
          const k = obj(raw)
          const known: Known = {
            number: typeof k.number === 'number' && Number.isSafeInteger(k.number) ? k.number : null,
            firstSeen: typeof k.firstSeen === 'string' ? k.firstSeen : '',
            lastSeen: typeof k.lastSeen === 'string' ? k.lastSeen : '',
            count: typeof k.count === 'number' ? k.count : 0,
            release: typeof k.release === 'string' ? k.release : ''
          }
          return [id, known]
        })
    )
    return { schema: 1, issues }
  } catch {
    // No file: nothing filed yet, or it was lost — the markers find what was (adopt).
    return { schema: 1, issues: {} }
  }
}

const digest = (text: string): Buffer => createHash('sha256').update(text).digest()

export function createCrashIssues(config: CrashIssuesConfig): CrashIssues {
  if (config.secret !== undefined && !SECRET_SHAPE.test(config.secret)) {
    throw new Error('crash issues: the alert secret must be 32-128 characters of [A-Za-z0-9_-]')
  }
  const line = config.fetch ?? ((url: string, init: RequestInit): Promise<Response> => fetch(url, init))
  const note = config.note ?? ((message: string): void => console.error(message))
  const glitchtip = new URL(config.glitchtip.origin)
  const gtBase = `${glitchtip.origin}${glitchtip.pathname.replace(/\/$/, '')}`
  const issuesPath = `${glitchtip.pathname.replace(/\/$/, '')}/${config.glitchtip.org}/issues/`
  const repo = config.github.repo
  const api = (config.github.api ?? 'https://api.github.com').replace(/\/$/, '')
  const file = crashIssuesFile(config.dataDir)
  const want = config.secret === undefined ? null : digest(config.secret)
  const project = config.glitchtip.project
  /** Not the project whose crashes are filed (a smoke test's, say): never filed, never recorded. */
  const elsewhere = (issue: unknown): boolean => project !== undefined && obj(obj(issue).project).slug !== project
  const tell = (kind: CrashIssueEvent['kind'], number: number, title: string, glitchtipId: number): void => {
    try {
      config.onIssue?.({ kind, number, title, url: `https://github.com/${repo}/issues/${number}`, glitchtipId })
    } catch (error) {
      note(`[crash-issues] telling of ${repo}#${number}: ${error instanceof Error ? error.message : 'failed'}`)
    }
  }

  let book = loadBook(file)
  let tail: Promise<void> = Promise.resolve()
  const queued = new Set<number>()
  let failures = 0

  const save = async (): Promise<void> => {
    mkdirSync(config.dataDir, { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, `${JSON.stringify(book, null, 2)}\n`, { mode: 0o600 })
    await rename(tmp, file)
  }

  const remember = async (id: number, known: Known): Promise<void> => {
    book = { ...book, issues: { ...book.issues, [String(id)]: known } }
    await save()
  }

  /** GlitchTip's API, with its read token. Throws on anything but 2xx; never says the token. */
  const readGlitchtip = async (pathname: string): Promise<unknown> => {
    const response = await line(`${gtBase}${pathname}`, {
      headers: { authorization: `Bearer ${config.glitchtip.token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`GlitchTip answered ${response.status} for ${pathname}`)
    return response.json()
  }

  /** GitHub's REST API on this repository's issues, with its issues token. */
  const github = async (method: string, pathname: string, body?: unknown): Promise<unknown> => {
    const response = await line(`${api}/repos/${repo}/issues${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${config.github.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'cookrew-registry-crash-bridge',
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
    })
    if (!response.ok) throw new GitHubError(response.status, `${method} issues${pathname.split('?')[0]}`)
    return response.json()
  }

  /** The issue as GitHub has it now, or null: it is gone (deleted, or moved away). */
  const issueOrGone = async (number: number): Promise<Record<string, unknown> | null> => {
    try {
      return obj(await github('GET', `/${number}`))
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 410)) return null
      throw error
    }
  }

  const numberOf = (value: unknown): number => {
    const n = obj(value).number
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw new Error('GitHub answered without an issue number')
    return n
  }

  /** The crash-labelled issue (not a pull request) whose body carries this issue's marker. */
  const adopt = async (id: number, firstSeen: string): Promise<number | null> => {
    const marker = issueMarker(id, firstSeen)
    for (let page = 1; page <= ADOPT_PAGES; page++) {
      const found = await github('GET', `?labels=crash&state=all&per_page=100&page=${page}`)
      const issues = Array.isArray(found) ? found.map(obj) : []
      const hit = issues.find((i) => i.pull_request === undefined && typeof i.body === 'string' && i.body.includes(marker))
      if (hit !== undefined) return numberOf(hit)
      if (issues.length < 100) break
    }
    return null
  }

  const sync = async (id: number): Promise<void> => {
    const issue = await readGlitchtip(`/api/0/issues/${id}/`)
    if (elsewhere(issue)) {
      note(`[crash-issues] GlitchTip issue ${id} is not ${project}'s: not filed`)
      return
    }
    const event = await readGlitchtip(`/api/0/issues/${id}/events/latest/`)
    const s = publicSummary(issue, event, `${glitchtip.origin}${issuesPath}${id}`)
    let known: Known | undefined = book.issues[String(id)]
    if (known !== undefined && known.firstSeen !== '' && s.firstSeen !== '' && known.firstSeen !== s.firstSeen) {
      // GlitchTip started over and numbers from 1 again: this id is another crash. Its old issue is not this one's.
      note(`[crash-issues] GlitchTip issue ${id} is another crash now (first seen ${s.firstSeen}): ${known.number === null ? 'its old record' : `${repo}#${known.number}`} is left alone`)
      known = undefined
    }
    const record = (number: number | null): Known => ({ number, firstSeen: s.firstSeen, lastSeen: s.lastSeen, count: s.count, release: s.release })
    if (!s.filable) {
      await remember(id, record(null))
      return
    }
    let number = known?.number ?? null
    let current = number === null ? null : await issueOrGone(number)
    if (current === null) {
      if (number !== null) note(`[crash-issues] ${repo}#${number} is gone: GlitchTip issue ${id} is filed again`)
      known = undefined
      number = await adopt(id, s.firstSeen)
      current = number === null ? null : await issueOrGone(number)
    }
    if (number === null || current === null) {
      const filed = numberOf(await github('POST', '', { title: s.title, body: renderIssueBody(s), labels: ['crash'] }))
      await remember(id, record(filed))
      note(`[crash-issues] GlitchTip issue ${id} filed as ${repo}#${filed}`)
      tell('filed', filed, s.title, id)
      return
    }
    if (current.state === 'closed') {
      const closedAt = isoOf(current.closed_at)
      const since = closedAt !== '' ? closedAt : (known?.lastSeen ?? '')
      // The milestone is the version the fix shipped in (the version manager sets it as it closes
      // the issue). GlitchTip reopens on an event from ANY other release, so a crash from an older
      // one — someone not yet updated — would read as a regression; only that version or a later one is.
      const fixedIn = versionIn(typeof obj(current.milestone).title === 'string' ? (obj(current.milestone).title as string) : '')
      const seenIn = versionIn(s.release)
      const fromBeforeTheFix = fixedIn !== null && seenIn !== null && compareVersions(seenIn, fixedIn) < 0
      const cameBack = current.state_reason !== 'not_planned' && s.status === 'unresolved' && s.lastSeen !== '' && s.lastSeen > since
      // Only a build the release pipeline made judges a fix (#141: a lane's 0.7.10-demo copy reopened it).
      if (cameBack && !isPipelineVersion(s.release)) {
        if (known?.lastSeen !== s.lastSeen) {
          note(`[crash-issues] GlitchTip issue ${id} seen again in ${s.release || 'no release'}, not a release build: ${repo}#${number} left closed`)
        }
      } else if (cameBack && !fromBeforeTheFix) {
        await github('PATCH', `/${number}`, { state: 'open' })
        await github('POST', `/${number}/labels`, { labels: ['regression'] })
        await github('POST', `/${number}/comments`, { body: renderComment(s, 'regression') })
        note(`[crash-issues] GlitchTip issue ${id} came back: ${repo}#${number} reopened`)
        tell('regression', number, s.title, id)
      }
    } else if (known !== undefined && s.lastSeen > known.lastSeen && (s.release !== known.release || s.count >= known.count * 2)) {
      await github('POST', `/${number}/comments`, { body: renderComment(s, 'again') })
    }
    await remember(id, record(number))
  }

  const enqueue = (id: number): void => {
    if (queued.has(id) || queued.size >= QUEUE_MAX) return
    queued.add(id)
    tail = tail
      .then(() => sync(id))
      .catch((error: unknown) => {
        failures += 1
        note(`[crash-issues] GlitchTip issue ${id}: ${error instanceof Error ? error.message : 'failed'}`)
      })
      .finally(() => queued.delete(id))
  }

  const idle = async (): Promise<void> => {
    let seen: Promise<void>
    do {
      seen = tail
      await seen
    } while (seen !== tail)
  }

  /** An issue id from an alert's link, if the link is this GlitchTip's, this organization's. */
  const idOf = (link: unknown): number | null => {
    if (typeof link !== 'string') return null
    let url: URL
    try {
      url = new URL(link)
    } catch {
      return null
    }
    if (url.origin !== glitchtip.origin || url.username !== '' || url.password !== '' || !url.pathname.startsWith(issuesPath)) return null
    const match = /^(\d{1,12})\/?$/.exec(url.pathname.slice(issuesPath.length))
    const id = match ? Number(match[1]) : Number.NaN
    return Number.isSafeInteger(id) && id > 0 ? id : null
  }

  const take = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!(request.headers['content-type'] ?? '').startsWith('application/json')) return json(response, 415, { error: 'unsupported_media_type' })
    const body = await readJsonBody(request, BODY_LIMIT)
    if (!body.ok) return json(response, body.reason === 'too_large' ? 413 : 400, { error: body.reason })
    const attachments = Array.isArray(body.value.attachments) ? body.value.attachments : []
    const ids = [...new Set(attachments.map((a) => idOf(obj(a).title_link)).filter((id): id is number => id !== null))].slice(0, IDS_PER_ALERT)
    for (const id of ids) enqueue(id)
    // Answered before the work: GlitchTip waits 10 s at most, and does not retry.
    json(response, 202, { queued: ids.length })
  }

  const sweep = async (): Promise<void> => {
    tail = tail
      .then(async () => {
        const found = await readGlitchtip(`/api/0/organizations/${config.glitchtip.org}/issues/?query=is%3Aunresolved&limit=100`)
        for (const raw of Array.isArray(found) ? found : []) {
          const issue = obj(raw)
          const id = Number(issue.id)
          if (!Number.isSafeInteger(id) || id <= 0 || (issue.status !== undefined && issue.status !== 'unresolved')) continue
          if (elsewhere(issue)) continue
          const known = book.issues[String(id)]
          if (known === undefined || isoOf(issue.lastSeen) > known.lastSeen) enqueue(id)
        }
      })
      .catch((error: unknown) => {
        failures += 1
        note(`[crash-issues] sweep: ${error instanceof Error ? error.message : 'failed'}`)
      })
    await idle()
  }

  const handle = (request: IncomingMessage, response: ServerResponse, pathname: string): boolean => {
    if (want === null || !pathname.startsWith(CRASH_ALERT_ROUTE)) return false
    const given = digest(pathname.slice(CRASH_ALERT_ROUTE.length))
    // Not this secret: the same 404 as no route at all.
    if (!timingSafeEqual(given, want)) {
      json(response, 404, { error: 'not_found' })
      return true
    }
    if (request.method !== 'POST') {
      json(response, 405, { error: 'method_not_allowed' })
      return true
    }
    void take(request, response).catch(() => json(response, 500, { error: 'failed' }))
    return true
  }

  return { handle, sweep, idle, failures: () => failures }
}
