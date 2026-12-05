import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import {
  CRASH_ALERT_ROUTE,
  crashIssuesFile,
  createCrashIssues,
  readCrashIssuesEnv,
  type CrashIssueEvent,
  type CrashIssues,
  type CrashIssuesConfig
} from '../registry/src/crash-issues'
import { issueMarker, publicSummary, renderIssueBody } from '../registry/src/crash-issue-summary'

/**
 * CRASHES INTO GITHUB ISSUES (registry/src/crash-issues.ts): a GlitchTip alert,
 * or the sweep, files one public issue per GlitchTip issue — a summary only —
 * and comments on it, or reopens it, when the crash is seen again. Over the
 * real router; GlitchTip and GitHub are stand-ins behind the injected fetch.
 */

const SECRET = 'q7Hk2mVx9pLr4TzW8nBc3YdF6sJg1aEu5oNi0KwZ'
const GT = 'https://crash.cookrew.test'
const ORG = 'cookrew'
const REPO = 'cookrew/cookrew-app'
const GH = 'https://api.github.com'
const GT_TOKEN = 'gt-token-not-for-issues-0123456789'
const GH_TOKEN = 'gh-token-not-for-issues-0123456789'

type Json = Record<string, unknown>

interface Seed {
  id: number
  count?: number
  status?: 'unresolved' | 'resolved' | 'ignored'
  level?: string
  kind?: string
  release?: string
  firstRelease?: string
  lastSeen?: string
  type?: string
  value?: string
  frames?: Json[]
  tags?: Record<string, string>
  firstSeen?: string
  /** The GlitchTip project's slug (cookrew-desktop unless said). */
  project?: string
}

const jsFrames = (): Json[] => [
  { filename: 'node:internal/process/task_queues', function: 'processTicksAndRejections', lineno: 95, in_app: false },
  // As a daemon before 0.7.5's parser fix wrote V8's `at async node:…:650:26`: the runtime's, whatever in_app says.
  { filename: 'async node:internal/modules/esm/loader', function: '?', lineno: 650, in_app: true },
  { filename: '~/Applications/Cookrew.app/Contents/Resources/app/node_modules/ws/lib/websocket.js', function: 'emit', lineno: 3, in_app: false },
  { filename: '~/Applications/Cookrew.app/Contents/Resources/app/out/daemon/index.js', function: 'Server.listen', lineno: 120, in_app: true },
  { filename: '~/Applications/Cookrew.app/Contents/Resources/app/out/daemon/index.js', function: 'openStore', lineno: 10, colno: 5, in_app: true }
]

/** GlitchTip, as its API answers (apps/issue_events/schema.py), and GitHub's issues. */
class World {
  readonly gt = new Map<number, { issue: Json; event: Json }>()
  readonly gh = new Map<number, { title: string; body: string; labels: string[]; state: 'open' | 'closed'; comments: string[]; pr?: boolean; milestone?: string }>()
  readonly calls: string[] = []
  readonly auth: string[] = []
  ghDown = false
  filed = 0

  seed(s: Seed): void {
    const type = s.type ?? 'TypeError'
    const value = s.value ?? 'cannot open ~/.cookrew/store for [email] with token=[redacted]'
    const release = s.release ?? 'cookrew@0.7.5'
    const tags = { kind: s.kind ?? 'js-exception', process: 'cookrewd', environment: 'mygo', 'os.name': 'macOS', release, ...s.tags }
    this.gt.set(s.id, {
      issue: {
        id: s.id,
        title: `${type}: ${value}`,
        culprit: 'openStore(out/daemon/index)',
        count: String(s.count ?? 3),
        level: s.level ?? 'error',
        status: s.status ?? 'unresolved',
        metadata: { type, value, function: 'openStore' },
        project: { id: s.project === undefined ? 1 : 2, slug: s.project ?? 'cookrew-desktop', name: s.project ?? 'cookrew-desktop' },
        shortId: `COOKREW-DESKTOP-${s.id}`,
        firstSeen: s.firstSeen ?? '2026-12-04T02:00:00.000000Z',
        lastSeen: s.lastSeen ?? '2026-12-04T02:10:00.000000Z',
        firstRelease: { version: s.firstRelease ?? release, shortVersion: s.firstRelease ?? release },
        lastRelease: { version: release, shortVersion: release },
        userCount: 0
      },
      event: {
        id: 'e'.repeat(32),
        dateCreated: s.lastSeen ?? '2026-12-04T02:10:00.000000Z',
        tags: Object.entries(tags).map(([key, v]) => ({ key, value: v })),
        entries: [
          { type: 'exception', data: { values: [{ type, value, stacktrace: { frames: s.frames ?? jsFrames() } }], hasSystemFrames: true } },
          { type: 'breadcrumbs', data: { values: [{ category: 'daemon', message: 'terminal_opened', timestamp: '2026-12-04T02:09:00Z' }] } }
        ],
        userReport: { comments: 'it broke while I typed my password hunter2', name: 'Cookrew user' }
      }
    })
  }

  readonly fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    this.calls.push(`${method} ${url}`)
    this.auth.push(`${new URL(url).origin} ${headers.get('authorization') ?? ''} ${headers.get('user-agent') ?? ''}`)
    const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Json) : {}
    if (url.startsWith(`${GT}/api/0/`)) {
      if (headers.get('authorization') !== `Bearer ${GT_TOKEN}`) return reply(401, { detail: 'no' })
      const u = new URL(url)
      const one = /^\/api\/0\/issues\/(\d+)\/$/.exec(u.pathname)
      const latest = /^\/api\/0\/issues\/(\d+)\/events\/latest\/$/.exec(u.pathname)
      if (one) return this.gt.has(Number(one[1])) ? reply(200, this.gt.get(Number(one[1]))?.issue) : reply(404, { detail: 'Not Found' })
      if (latest) return this.gt.has(Number(latest[1])) ? reply(200, this.gt.get(Number(latest[1]))?.event) : reply(404, { detail: 'Not Found' })
      if (u.pathname === `/api/0/organizations/${ORG}/issues/`) {
        const all = [...this.gt.values()].map((x) => x.issue).filter((i) => i.status === 'unresolved')
        return reply(200, all.sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen))))
      }
      return reply(404, { detail: 'Not Found' })
    }
    if (url.startsWith(`${GH}/repos/${REPO}/issues`)) {
      if (this.ghDown) return reply(503, { message: 'down' })
      if (headers.get('authorization') !== `Bearer ${GH_TOKEN}` || !headers.get('user-agent')) return reply(401, { message: 'Bad credentials' })
      const u = new URL(url)
      const rest = u.pathname.slice(`/repos/${REPO}/issues`.length)
      const view = (n: number): Json => {
        const i = this.gh.get(n)
        return {
          number: n,
          html_url: `https://github.com/${REPO}/issues/${n}`,
          state: i?.state,
          title: i?.title,
          body: i?.body,
          labels: i?.labels.map((name) => ({ name })),
          milestone: i?.milestone === undefined ? null : { title: i.milestone },
          ...(i?.pr ? { pull_request: {} } : {})
        }
      }
      if (rest === '' && method === 'POST') {
        // GitHub never gives a number twice, a deleted issue's included.
        const n = Math.max(this.filed, ...this.gh.keys()) + 1
        this.filed = n
        this.gh.set(n, { title: String(body.title), body: String(body.body), labels: (body.labels as string[]) ?? [], state: 'open', comments: [] })
        return reply(201, view(n))
      }
      if (rest === '' && method === 'GET') {
        const page = Number(u.searchParams.get('page') ?? '1')
        const label = u.searchParams.get('labels')
        const all = [...this.gh.keys()].filter((n) => label === null || this.gh.get(n)?.labels.includes(label)).map(view)
        return reply(200, all.slice((page - 1) * 100, page * 100))
      }
      const m = /^\/(\d+)(\/comments|\/labels)?$/.exec(rest)
      const issue = m ? this.gh.get(Number(m[1])) : undefined
      if (!m || !issue) return reply(404, { message: 'Not Found' })
      if (m[2] === '/comments' && method === 'POST') {
        issue.comments.push(String(body.body))
        return reply(201, { id: issue.comments.length })
      }
      if (m[2] === '/labels' && method === 'POST') {
        for (const l of body.labels as string[]) if (!issue.labels.includes(l)) issue.labels.push(l)
        return reply(200, issue.labels.map((name) => ({ name })))
      }
      if (m[2] === undefined && method === 'PATCH') {
        if (body.state === 'open' || body.state === 'closed') issue.state = body.state
        return reply(200, view(Number(m[1])))
      }
      if (m[2] === undefined && method === 'GET') return reply(200, view(Number(m[1])))
      return reply(405, { message: 'no' })
    }
    return reply(599, { message: `the test world has no ${url}` })
  }
}

interface Site {
  origin: string
  bridge: CrashIssues | null
  close: () => Promise<void>
}

let dir = ''
let world = new World()
let sites: Site[] = []

const bridgeFor = (at: string = dir): CrashIssues => bridgeWith({ dataDir: at })

/** A bridge with some settings of its own (no route, one project, a listener). */
const bridgeWith = (extra: Partial<CrashIssuesConfig>): CrashIssues =>
  createCrashIssues({
    secret: SECRET,
    glitchtip: { origin: GT, org: ORG, token: GT_TOKEN },
    github: { repo: REPO, token: GH_TOKEN },
    dataDir: dir,
    fetch: world.fetch,
    note: () => {},
    ...extra
  })

async function up(bridge: CrashIssues | null = bridgeFor()): Promise<Site> {
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    ...(bridge === null ? {} : { crashIssues: bridge })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const site: Site = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bridge,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
  sites.push(site)
  return site
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'crash-issues-'))
  world = new World()
})
afterEach(async () => {
  for (const site of sites) await site.close()
  sites = []
  rmSync(dir, { recursive: true, force: true })
})

/** GlitchTip's generic webhook (apps/alerts/webhooks.py · send_issue_as_webhook). */
const alertFor = (...links: string[]): Json => ({
  text: links.length > 1 ? `GlitchTip Alert (${links.length} issues)` : 'GlitchTip Alert',
  attachments: links.map((link) => ({
    title: 'TypeError: cannot open ~/.cookrew/store for [email]',
    title_link: link,
    text: 'openStore(out/daemon/index)',
    color: '#e52b50',
    fields: [{ title: 'Project', value: 'cookrew-desktop', short: true }],
    mrkdown_in: ['text']
  }))
})
const linkOf = (id: number | string): string => `${GT}/${ORG}/issues/${id}`

const post = (at: Site, body: unknown, secret = SECRET, contentType = 'application/json'): Promise<Response> =>
  fetch(`${at.origin}${CRASH_ALERT_ROUTE}${secret}`, { method: 'POST', headers: { 'content-type': contentType }, body: typeof body === 'string' ? body : JSON.stringify(body) })

/** Posts an alert and waits for the bridge to finish what it set off. */
const alerted = async (at: Site, ...ids: number[]): Promise<void> => {
  const response = await post(at, alertFor(...ids.map(linkOf)))
  expect(response.status).toBe(202)
  await at.bridge?.idle()
}

describe('the door: POST /v1/crash-alerts/<secret>', () => {
  it('not configured: there is no route', async () => {
    const at = await up(null)
    expect((await post(at, alertFor(linkOf(1)))).status).toBe(404)
  })

  it('a wrong secret is the same 404, and nothing is asked of GlitchTip or GitHub', async () => {
    world.seed({ id: 101 })
    const at = await up()
    for (const secret of ['', 'nope', `${SECRET}x`, SECRET.slice(0, -1), SECRET.toLowerCase()]) {
      expect((await post(at, alertFor(linkOf(101)), secret)).status).toBe(404)
    }
    await at.bridge?.idle()
    expect(world.calls).toEqual([])
    expect((await fetch(`${at.origin}${CRASH_ALERT_ROUTE}${SECRET}`)).status).toBe(405)
  })

  it('JSON only, and small', async () => {
    const at = await up()
    expect((await post(at, 'x=1', SECRET, 'application/x-www-form-urlencoded')).status).toBe(415)
    expect((await post(at, { text: 'x'.repeat(70_000), attachments: [] })).status).toBe(413)
    expect((await post(at, '{not json')).status).toBe(400)
  })

  it("only links to this GlitchTip and this organization's issues are followed", async () => {
    world.seed({ id: 5 })
    const at = await up()
    const response = await post(at, alertFor('https://evil.example/cookrew/issues/5', `${GT}/other-org/issues/5`, `${GT}/${ORG}/issues/abc`, `http://crash.cookrew.test/${ORG}/issues/5`, `${GT}@evil.example/${ORG}/issues/5`))
    expect(response.status).toBe(202)
    await at.bridge?.idle()
    expect(world.calls).toEqual([])
  })
})

describe('a crash becomes one public issue', () => {
  it('a new crash: one GitHub issue, labelled crash, with the summary and nothing else', async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    expect([...world.gh.keys()]).toEqual([1])
    const issue = world.gh.get(1)
    expect(issue?.labels).toEqual(['crash'])
    expect(issue?.title).toBe('[crash] TypeError in openStore')
    const body = issue?.body ?? ''
    for (const shown of ['`cookrew@0.7.5`', '| Events | 3 |', `${GT}/${ORG}/issues/101`, 'js-exception', 'macOS', 'mygo']) {
      expect(body).toContain(shown)
    }
    // Our two frames, innermost first; the runtime's (node:, an async node: one too) and a library's are not ours.
    expect(body).toContain('```text\nopenStore (out/daemon/index.js:10)\nServer.listen (out/daemon/index.js:120)\n```')
    // Never the message, the steps, the feedback, other people's code, or anyone's tokens.
    for (const hidden of ['cannot open', '[email]', '[redacted]', '.cookrew/store', 'terminal_opened', 'hunter2', 'node_modules', 'websocket.js', 'processTicksAndRejections', 'Applications', GT_TOKEN, GH_TOKEN]) {
      expect(body).not.toContain(hidden)
    }
    // GlitchTip is read with its token, GitHub written with its own; neither is sent to the other.
    expect(world.auth.filter((a) => a.startsWith(GT)).every((a) => a.includes(`Bearer ${GT_TOKEN}`))).toBe(true)
    expect(world.auth.filter((a) => a.startsWith(GH)).every((a) => a.includes(`Bearer ${GH_TOKEN}`) && !a.includes(GT_TOKEN))).toBe(true)
  })

  it('the same crash again: a comment on its issue when there is news, never a second issue', async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    await alerted(at, 101)
    expect(world.gh.size).toBe(1)
    expect(world.gh.get(1)?.comments).toEqual([]) // nothing new: nothing said
    world.seed({ id: 101, count: 9, release: 'cookrew@0.7.6', firstRelease: 'cookrew@0.7.5', lastSeen: '2026-12-04T05:00:00.000000Z' })
    await alerted(at, 101)
    expect(world.gh.size).toBe(1)
    const [comment] = world.gh.get(1)?.comments ?? []
    expect(comment).toContain('`cookrew@0.7.6`')
    expect(comment).toContain('| Events | 9 |')
    expect(comment).not.toContain('cannot open')
  })

  it('two alerts for one new crash at once still file one issue', async () => {
    world.seed({ id: 301 })
    const at = await up()
    await Promise.all([post(at, alertFor(linkOf(301))), post(at, alertFor(linkOf(301), linkOf(301)))])
    await at.bridge?.idle()
    expect(world.gh.size).toBe(1)
  })

  it('the bridge forgot (its file is gone): the marker in the issue finds it, no second one', async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    rmSync(crashIssuesFile(dir))
    const again = await up(bridgeFor())
    world.seed({ id: 101, count: 4 })
    await alerted(again, 101)
    expect(world.gh.size).toBe(1)
  })

  it('GlitchTip started over (an id names another crash now): the old issue is left alone, a new one filed', async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    // A new GlitchTip (or one restored without its issues) numbers from 1 again: the same id, another crash.
    world.seed({ id: 101, type: 'RangeError', firstSeen: '2026-12-09T08:00:00.000000Z', lastSeen: '2026-12-09T08:00:00.000000Z' })
    await alerted(at, 101)
    expect(world.gh.size).toBe(2)
    expect(world.gh.get(1)).toMatchObject({ state: 'open', comments: [], labels: ['crash'] })
    expect(world.gh.get(2)?.title).toBe('[crash] RangeError in openStore')
  })

  it('an issue GitHub no longer has (deleted): filed again, never stuck on it', async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    world.gh.delete(1)
    world.seed({ id: 101, count: 9, lastSeen: '2026-12-04T05:00:00.000000Z' })
    await alerted(at, 101)
    expect([...world.gh.keys()]).toEqual([2])
    world.seed({ id: 101, count: 30, release: 'cookrew@0.7.6', lastSeen: '2026-12-04T06:00:00.000000Z' })
    await alerted(at, 101)
    expect(world.gh.get(2)?.comments).toHaveLength(1)
  })

  it('user reports and info-level events are not crashes: no issue', async () => {
    world.seed({ id: 501, level: 'info', kind: 'user-report', type: 'User report' })
    const at = await up()
    await alerted(at, 501)
    expect(world.gh.size).toBe(0)
  })

  it('GitHub down: nothing recorded, and the sweep files it later', async () => {
    world.seed({ id: 401 })
    const at = await up()
    world.ghDown = true
    await alerted(at, 401)
    expect(world.gh.size).toBe(0)
    world.ghDown = false
    await at.bridge?.sweep()
    expect(world.gh.size).toBe(1)
  })
})

describe('the sweep: what GlitchTip never alerts on again', () => {
  it('a crash seen again after its issue was closed: reopened, labelled regression, said so', async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    const issue = world.gh.get(1)
    if (issue) issue.state = 'closed' // the fix shipped (the version manager closed it)
    // GlitchTip reopens its own issue on an event from another release, and does not alert twice.
    world.seed({ id: 101, count: 5, release: 'cookrew@0.7.6', firstRelease: 'cookrew@0.7.5', lastSeen: '2026-12-05T01:00:00.000000Z' })
    await at.bridge?.sweep()
    expect(issue?.state).toBe('open')
    expect(issue?.labels).toEqual(['crash', 'regression'])
    expect(issue?.comments.at(-1)).toContain('Regression')
    expect(issue?.comments.at(-1)).toContain('`cookrew@0.7.6`')
  })

  it("a crash from a version older than the fix's milestone is no regression: the issue stays closed", async () => {
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    const issue = world.gh.get(1)
    if (issue) {
      issue.state = 'closed'
      issue.milestone = '0.7.6' // the version manager: fixed in 0.7.6, shipped
    }
    // GlitchTip reopens its own issue on an event from ANY other release, older ones too
    // (apps/event_ingest/process_event.py): someone not yet updated still crashes on 0.7.5.
    world.seed({ id: 101, count: 4, release: 'cookrew@0.7.5', lastSeen: '2026-12-05T01:00:00.000000Z' })
    await at.bridge?.sweep()
    expect(issue).toMatchObject({ state: 'closed', labels: ['crash'], comments: [] })
    // A preview of the fix's version is before it (semver), and may predate the fix (#141).
    world.seed({ id: 101, count: 4, release: 'cookrew@0.7.6-preview.202612041722', lastSeen: '2026-12-05T01:30:00.000000Z' })
    await at.bridge?.sweep()
    expect(issue).toMatchObject({ state: 'closed', labels: ['crash'], comments: [] })
    // The fixed version itself, or a later one: the fix did not hold.
    world.seed({ id: 101, count: 5, release: 'cookrew@0.7.6', lastSeen: '2026-12-05T02:00:00.000000Z' })
    await at.bridge?.sweep()
    expect(issue?.state).toBe('open')
    expect(issue?.labels).toEqual(['crash', 'regression'])
  })

  it('files what no alert brought (more issues than one alert carries, or the registry was down), once', async () => {
    world.seed({ id: 201, lastSeen: '2026-12-04T02:20:00.000000Z' })
    world.seed({ id: 202, lastSeen: '2026-12-04T02:21:00.000000Z' })
    world.seed({ id: 203, status: 'resolved' })
    const at = await up()
    await at.bridge?.sweep()
    expect(world.gh.size).toBe(2)
    await at.bridge?.sweep()
    expect(world.gh.size).toBe(2)
    expect([...world.gh.values()].every((i) => i.comments.length === 0)).toBe(true)
  })

  it('a pull request that carries the label is not a crash issue', async () => {
    world.gh.set(1, { title: 'fix', body: issueMarker(101, '2026-12-04T02:00:00.000Z'), labels: ['crash'], state: 'open', comments: [], pr: true })
    world.seed({ id: 101 })
    const at = await up()
    await alerted(at, 101)
    expect(world.gh.size).toBe(2)
    expect(world.gh.get(1)?.comments).toEqual([])
  })
})

describe('one project, no route, and what the bridge tells', () => {
  it('a bridge with no secret has no route, and its sweep still files', async () => {
    world.seed({ id: 101 })
    const bridge = bridgeWith({ secret: undefined })
    const at = await up(bridge)
    expect((await post(at, alertFor(linkOf(101)))).status).toBe(404)
    expect((await post(at, alertFor(linkOf(101)), '')).status).toBe(404)
    expect(world.calls).toEqual([])
    await bridge.sweep()
    expect(world.gh.size).toBe(1)
  })

  it("files only the named project's crashes: another project's (a smoke test's) never, by sweep or by alert", async () => {
    world.seed({ id: 101 })
    world.seed({ id: 102, project: 'cookrew-smoke', lastSeen: '2026-12-04T02:30:00.000000Z' })
    const bridge = bridgeWith({ glitchtip: { origin: GT, org: ORG, token: GT_TOKEN, project: 'cookrew-desktop' } })
    const at = await up(bridge)
    await alerted(at, 102)
    expect(world.gh.size).toBe(0)
    await bridge.sweep()
    expect([...world.gh.values()].map((i) => /glitchtip-issue=(\d+)/.exec(i.body)?.[1])).toEqual(['101'])
  })

  // Crash issue #141 (2026-12-05 06:58 UTC): an event from cookrew@0.7.10-demo.1205, a lane's demo
  // copy in /tmp, reopened it as a regression of the 0.7.8 fix.
  it('a build the release pipeline did not make (-demo, -dev, unparsable) never reopens and is no regression', async () => {
    const told: CrashIssueEvent[] = []
    world.seed({ id: 101 })
    const bridge = bridgeWith({ onIssue: (event) => told.push(event) })
    const at = await up(bridge)
    await alerted(at, 101)
    const issue = world.gh.get(1)
    if (issue) {
      issue.state = 'closed'
      issue.milestone = '0.7.8'
    }
    let minute = 10
    for (const release of ['cookrew@0.7.10-demo.1205', 'cookrew@0.7.10-dev', 'cookrew@0.7.10-preview.1', 'cookrew@main', '']) {
      world.seed({ id: 101, count: minute, release, lastSeen: `2026-12-05T07:${minute++}:00.000000Z` })
      await bridge.sweep()
      expect(`${release}: ${issue?.state} ${issue?.labels.join(',')} ${issue?.comments.length}`).toBe(`${release}: closed crash 0`)
    }
    expect(told.map((e) => e.kind)).toEqual(['filed'])
    // A release or a pipeline preview at or after the fix still does.
    world.seed({ id: 101, count: 30, release: 'cookrew@0.7.10-preview.202612050658', lastSeen: '2026-12-05T08:00:00.000000Z' })
    await bridge.sweep()
    expect(issue?.state).toBe('open')
    expect(told.map((e) => e.kind)).toEqual(['filed', 'regression'])
  })

  it('tells of each issue it files and each regression it reopens, and of nothing else', async () => {
    const told: CrashIssueEvent[] = []
    world.seed({ id: 101 })
    const bridge = bridgeWith({ onIssue: (event) => told.push(event) })
    const at = await up(bridge)
    await alerted(at, 101)
    world.seed({ id: 101, count: 9, release: 'cookrew@0.7.6', lastSeen: '2026-12-04T05:00:00.000000Z' })
    await alerted(at, 101) // a comment on the open issue: not news to tell
    const issue = world.gh.get(1)
    if (issue) issue.state = 'closed'
    world.seed({ id: 101, count: 12, release: 'cookrew@0.7.7', lastSeen: '2026-12-05T05:00:00.000000Z' })
    await bridge.sweep()
    expect(told.map((e) => `${e.kind} #${e.number} ${e.glitchtipId}`)).toEqual(['filed #1 101', 'regression #1 101'])
    expect(told[0]).toMatchObject({ title: '[crash] TypeError in openStore', url: `https://github.com/${REPO}/issues/1` })
  })
})

describe('settings (main.ts reads them from the environment only)', () => {
  const full = {
    CRASH_ALERT_SECRET: SECRET,
    CRASH_GLITCHTIP_ORIGIN: GT,
    CRASH_GLITCHTIP_ORG: ORG,
    CRASH_GLITCHTIP_TOKEN: GT_TOKEN,
    CRASH_GITHUB_TOKEN: GH_TOKEN
  }

  it('all five, or no bridge; what is missing is named, never a value', () => {
    const none = readCrashIssuesEnv({}, '/data')
    expect(none.config).toBeNull()
    expect(none.missing).toEqual(['CRASH_ALERT_SECRET', 'CRASH_GLITCHTIP_ORIGIN', 'CRASH_GLITCHTIP_ORG', 'CRASH_GLITCHTIP_TOKEN', 'CRASH_GITHUB_TOKEN'])
    const some = readCrashIssuesEnv({ ...full, CRASH_GITHUB_TOKEN: ' ' }, '/data')
    expect(some.config).toBeNull()
    expect(some.missing).toEqual(['CRASH_GITHUB_TOKEN'])
    const all = readCrashIssuesEnv(full, '/data')
    expect(all.config?.github).toEqual({ repo: 'cookrew/cookrew-app', token: GH_TOKEN })
    expect(all.sweepMinutes).toBe(10)
    expect(readCrashIssuesEnv({ ...full, CRASH_SWEEP_MINUTES: '0' }, '/data').sweepMinutes).toBe(10)
    // One project, if named (CRASH_GLITCHTIP_PROJECT); else every project in the organization.
    expect(all.config?.glitchtip.project).toBeUndefined()
    expect(readCrashIssuesEnv({ ...full, CRASH_GLITCHTIP_PROJECT: ' cookrew-desktop ' }, '/data').config?.glitchtip.project).toBe('cookrew-desktop')
  })

  it('a short or odd secret is refused at the start, not used', () => {
    for (const secret of ['short', `${'a'.repeat(31)}`, `${'a'.repeat(40)}/x`, `${'a'.repeat(40)}?`]) {
      expect(() => createCrashIssues({ ...readCrashIssuesEnv(full, dir).config!, secret })).toThrow(/secret/)
    }
  })
})

describe('publicSummary: what may be public', () => {
  const summarize = (issue: Json, event: Json) => publicSummary(issue, event, linkOf(7))

  it('frames from Go, and names that would ping, link or break the table are dropped', () => {
    const go = { filename: 'capture.go', abs_path: '~/workspace/cookrew-dev/native/core/crash/capture.go', module: 'github.com/cookrew/cookrew-app/native/core/crash', function: '(*Capturer).Recover', lineno: 151, in_app: true }
    const bad = [
      { filename: '~/x/out/daemon/index.js', function: 'hi @owner', lineno: 1, in_app: true },
      { filename: '~/x/out/daemon/index.js', function: 'a`b|c#1', lineno: 2, in_app: true },
      { filename: '/Users/[user]/secret dir/x.js', function: 'ok', lineno: 'nine', in_app: true }
    ]
    const s = summarize(
      { id: 7, count: '2', level: 'fatal', status: 'unresolved', metadata: { type: '*runtime.TypeAssertionError' }, firstSeen: '2026-12-04T02:00:00Z', lastSeen: '2026-12-04T02:00:00Z', lastRelease: { version: 'cookrew@0.7.5' } },
      { tags: [{ key: 'kind', value: 'go-panic' }, { key: 'process', value: 'app' }, { key: 'release', value: 'cookrew@0.7.5 <script>' }], entries: [{ type: 'exception', data: { values: [{ type: '*runtime.TypeAssertionError', stacktrace: { frames: [...bad, go] } }] } }] }
    )
    // Innermost first (Sentry lists frames outermost first); a file outside our own folders is no file of ours to show.
    expect(s.frames).toEqual(['crash.(*Capturer).Recover (native/core/crash/capture.go:151)', 'ok (?)', '? (out/daemon/index.js:2)', '? (out/daemon/index.js:1)'])
    expect(s.release).toBe('cookrew@0.7.5') // the tag was not a version: the issue's own is used
    expect(s.type).toBe('*runtime.TypeAssertionError')
  })

  it('a message event (the daemon quit, an unclean exit) has a fixed title of its own, never its message', () => {
    const s = summarize(
      { id: 7, count: '1', level: 'fatal', status: 'unresolved', title: 'cookrewd quit unexpectedly (signal killed) at /Users/alice', metadata: { title: 'cookrewd quit unexpectedly (signal killed) at /Users/alice' }, firstSeen: '2026-12-04T02:00:00Z', lastSeen: '2026-12-04T02:00:00Z' },
      { tags: [{ key: 'kind', value: 'daemon-exit' }, { key: 'exit', value: 'signal killed' }], entries: [] }
    )
    expect(s.title).toBe('[crash] cookrewd quit unexpectedly (signal killed)')
    const body = renderIssueBody(s)
    expect(body).not.toContain('alice')
    expect(body).toContain('daemon-exit')
  })
})
