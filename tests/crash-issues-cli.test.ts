import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadSettings, mergeNotices, deliverNotices, refsIn, runCli, type CliDeps, type Notice } from '../registry/src/crash-issues-cli'
import { crashIssuesFile } from '../registry/src/crash-issues'
import { compareVersions, isPipelineVersion, issueMarker, versionIn } from '../registry/src/crash-issue-summary'

/**
 * THE CRASH BRIDGE AS A JOB ON THE OWNER'S MAC (registry/src/crash-issues-cli.ts):
 * `sweep` (and telling the version manager until it has heard), `show` (the
 * whole report, for the agent fixing it; it is printed, never written anywhere)
 * and `ship` (milestone, close, resolve in GlitchTip). GitHub and GlitchTip are
 * stand-ins behind the injected fetch; gh, cookrew and git behind the injected run.
 */

const GT = 'https://crash.cookrew.test'
const GH = 'https://api.github.com'
const REPO = 'cookrew/cookrew-app'
const READ_TOKEN = 'read-0123456789abcdefghijk'
const WRITE_TOKEN = 'write-0123456789abcdefghijk'
const GH_TOKEN = 'ghtok-0123456789abcdefghijk'

type Json = Record<string, unknown>

interface GhIssue {
  title: string
  body: string
  labels: string[]
  state: 'open' | 'closed'
  stateReason?: string
  comments: string[]
  milestone?: number
  pr?: boolean
}

class Fake {
  readonly gh = new Map<number, GhIssue>()
  readonly milestones: { number: number; title: string }[] = []
  readonly gt = new Map<number, { issue: Json; event: Json }>()
  readonly writes: string[] = []
  readonly runs: string[][] = []
  cookrewFails = false
  /** The card it tells has left the workspace. */
  agentGone = false
  noteFails = false
  git: Record<string, string> = {}
  /** The latest ci.yml push run per branch (GitHub Actions). */
  ciRuns: Record<string, { id: number; conclusion: string }> = {}
  /** What each `gh agent-task create` was given (its -F file, read as it ran). */
  readonly tasks: string[] = []
  taskFails = false

  gtIssue(id: number, o: { project?: string; release?: string; lastSeen?: string } = {}): void {
    const release = o.release ?? 'cookrew@0.7.5'
    this.gt.set(id, {
      issue: {
        id,
        title: 'TypeError: cannot open ~/.cookrew/store for [email]',
        culprit: 'openStore(out/daemon/index)',
        count: '3',
        level: 'fatal',
        status: 'unresolved',
        metadata: { type: 'TypeError', value: 'cannot open ~/.cookrew/store for [email]' },
        project: { id: 1, slug: o.project ?? 'cookrew-desktop', name: o.project ?? 'cookrew-desktop' },
        firstSeen: '2026-12-04T02:00:00.000000Z',
        lastSeen: o.lastSeen ?? '2026-12-04T02:10:00.000000Z',
        firstRelease: { version: 'cookrew@0.7.5' },
        lastRelease: { version: release }
      },
      event: {
        eventID: 'e'.repeat(32),
        dateCreated: '2026-12-04T02:10:00.000000Z',
        tags: [
          { key: 'kind', value: 'js-exception' },
          { key: 'process', value: 'cookrewd' },
          { key: 'release', value: release }
        ],
        entries: [
          {
            type: 'exception',
            data: {
              values: [
                {
                  type: 'TypeError',
                  value: 'cannot open ~/.cookrew/store for [email]',
                  stacktrace: {
                    frames: [
                      { filename: 'out/daemon/index.js', function: 'boot', lineno: 3, in_app: true },
                      { filename: 'out/daemon/index.js', function: 'openStore', lineno: 10, in_app: true }
                    ]
                  }
                }
              ]
            }
          },
          {
            type: 'breadcrumbs',
            data: {
              values: [
                { timestamp: '2026-12-04T02:09:00Z', category: 'daemon', message: 'terminal_opened' },
                { timestamp: '2026-12-04T02:09:30Z', category: 'app', message: 'power', data: { state: 'resume' } }
              ]
            }
          }
        ],
        userReport: { comments: 'it stopped while I typed into a card' }
      }
    })
  }

  ghIssue(n: number, o: { gtId?: number; labels?: string[]; pr?: boolean } = {}): void {
    this.gh.set(n, {
      title: '[crash] TypeError in openStore',
      body: o.gtId === undefined ? 'no marker here' : `${issueMarker(o.gtId, '2026-12-04T02:00:00.000Z')}\n| | |`,
      labels: o.labels ?? ['crash'],
      state: 'open',
      comments: [],
      ...(o.pr ? { pr: true } : {})
    })
  }

  readonly fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method ?? 'GET').toUpperCase()
    const auth = new Headers(init.headers).get('authorization') ?? ''
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Json) : {}
    const reply = (status: number, value: unknown): Response =>
      new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
    if (method !== 'GET') this.writes.push(`${method} ${url.replace(GT, 'GT').replace(GH, 'GH')}`)
    const u = new URL(url)
    if (url.startsWith(GT)) {
      if (auth !== `Bearer ${READ_TOKEN}` && auth !== `Bearer ${WRITE_TOKEN}`) return reply(401, { detail: 'no' })
      const one = /^\/api\/0\/issues\/(\d+)\/$/.exec(u.pathname)
      const latest = /^\/api\/0\/issues\/(\d+)\/events\/latest\/$/.exec(u.pathname)
      if (one && method === 'PUT') {
        if (auth !== `Bearer ${WRITE_TOKEN}`) return reply(403, { detail: 'read token' })
        const x = this.gt.get(Number(one[1]))
        if (!x) return reply(404, {})
        x.issue = { ...x.issue, status: body.status, statusDetails: body.statusDetails ?? {} }
        return reply(200, x.issue)
      }
      if (one) return this.gt.has(Number(one[1])) ? reply(200, this.gt.get(Number(one[1]))?.issue) : reply(404, {})
      if (latest) return this.gt.has(Number(latest[1])) ? reply(200, this.gt.get(Number(latest[1]))?.event) : reply(404, {})
      if (u.pathname === '/api/0/organizations/cookrew/issues/') {
        return reply(200, [...this.gt.values()].map((x) => x.issue).filter((i) => i.status === 'unresolved'))
      }
      return reply(404, {})
    }
    if (url.startsWith(`${GH}/repos/${REPO}/`)) {
      if (auth !== `Bearer ${GH_TOKEN}`) return reply(401, { message: 'Bad credentials' })
      const rest = u.pathname.slice(`/repos/${REPO}`.length)
      const view = (n: number): Json => {
        const i = this.gh.get(n) as GhIssue
        const m = this.milestones.find((x) => x.number === i.milestone)
        return {
          number: n,
          title: i.title,
          body: i.body,
          state: i.state,
          state_reason: i.stateReason ?? null,
          labels: i.labels.map((name) => ({ name })),
          milestone: m ?? null,
          ...(i.pr ? { pull_request: {} } : {})
        }
      }
      if (rest === '/actions/workflows/ci.yml/runs' && method === 'GET') {
        const r = this.ciRuns[u.searchParams.get('branch') ?? '']
        return reply(200, { workflow_runs: r === undefined ? [] : [{ id: r.id, conclusion: r.conclusion, head_sha: 'abcdef0123456789', html_url: `https://github.com/${REPO}/actions/runs/${r.id}` }] })
      }
      if (/^\/actions\/runs\/\d+\/jobs$/.test(rest)) return reply(200, { jobs: [{ name: 'test (macos)', conclusion: 'failure', steps: [{ name: 'go test', conclusion: 'failure' }] }] })
      if (rest === '/milestones' && method === 'GET') return reply(200, this.milestones)
      if (rest === '/milestones' && method === 'POST') {
        const m = { number: this.milestones.length + 1, title: String(body.title) }
        this.milestones.push(m)
        return reply(201, m)
      }
      if (rest === '/issues' && method === 'GET') return reply(200, [...this.gh.keys()].map(view))
      if (rest === '/issues' && method === 'POST') {
        const n = this.gh.size + 1
        this.gh.set(n, { title: String(body.title), body: String(body.body), labels: body.labels as string[], state: 'open', comments: [] })
        return reply(201, view(n))
      }
      const m = /^\/issues\/(\d+)(\/comments|\/labels)?$/.exec(rest)
      const issue = m ? this.gh.get(Number(m[1])) : undefined
      if (!m || !issue) return reply(404, { message: 'Not Found' })
      if (m[2] === '/comments') {
        issue.comments.push(String(body.body))
        return reply(201, {})
      }
      if (m[2] === '/labels') {
        issue.labels.push(...(body.labels as string[]))
        return reply(200, [])
      }
      if (method === 'PATCH') {
        if (body.state === 'open' || body.state === 'closed') issue.state = body.state
        if (typeof body.state_reason === 'string') issue.stateReason = body.state_reason
        if (typeof body.milestone === 'number') issue.milestone = body.milestone
        return reply(200, view(Number(m[1])))
      }
      return reply(200, view(Number(m[1])))
    }
    return reply(599, { message: `no ${url} here` })
  }

  readonly run: CliDeps['run'] = async (cmd, args) => {
    this.runs.push([cmd, ...args])
    if (cmd === 'gh') return { code: 0, stdout: `${GH_TOKEN}\n`, stderr: '' }
    if (cmd === 'env' && args.includes('agent-task')) {
      if (this.taskFails) return { code: 1, stdout: '', stderr: 'agent task could not be created' }
      const file = args[args.indexOf('-F') + 1] ?? ''
      this.tasks.push(readFileSync(file, 'utf8'))
      return { code: 0, stdout: `https://github.com/${REPO}/pull/${900 + this.tasks.length}\n`, stderr: '' }
    }
    if (cmd === 'osascript') return { code: this.noteFails ? 1 : 0, stdout: '', stderr: '' }
    if (cmd === 'cookrew' && this.agentGone) return { code: 1, stdout: '', stderr: "cookrew: Agent '版本经理' not found in any workspace or among your connections." }
    if (cmd === 'cookrew') {
      return this.cookrewFails
        ? { code: 1, stdout: '', stderr: 'cookrew: refused: owner is composing — the input box is theirs' }
        : { code: 0, stdout: 'abc\n(started — await it with: cookrew dispatch abc)\n', stderr: '' }
    }
    if (cmd === 'git') {
      const key = args.slice(2).join(' ')
      return key in this.git ? { code: 0, stdout: this.git[key] ?? '', stderr: '' } : { code: 128, stdout: '', stderr: `no ${key}` }
    }
    return { code: 127, stdout: '', stderr: 'no such program' }
  }
}

let home = ''
let fake = new Fake()
let said: string[] = []

const deps = (): CliDeps => ({
  home,
  fetch: fake.fetch,
  run: fake.run,
  out: (line) => said.push(line),
  err: (line) => said.push(`ERR ${line}`),
  now: () => Date.UTC(2026, 11, 4, 8, 0, 0)
})

const cli = (...argv: string[]): Promise<number> => runCli(argv, deps())

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'crash-cli-'))
  fake = new Fake()
  said = []
  writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ glitchtip: { origin: GT }, github: { account: 'someone' }, notify: { as: '埋点与崩溃上报', to: '版本经理' } })
  )
  writeFileSync(path.join(home, 'glitchtip-read.token'), `${READ_TOKEN}\n`, { mode: 0o600 })
  writeFileSync(path.join(home, 'glitchtip-write.token'), `${WRITE_TOKEN}\n`, { mode: 0o600 })
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const noticesOf = (): Notice[] => JSON.parse(readFileSync(path.join(home, 'notices.json'), 'utf8')) as Notice[]
const told = (): string[][] => fake.runs.filter((r) => r[0] === 'cookrew')

describe('settings', () => {
  it('defaults to crash.cookrew.dev, cookrew / cookrew-desktop and the public repository; config.json overrides', () => {
    rmSync(path.join(home, 'config.json'))
    expect(loadSettings(home)).toEqual({
      glitchtip: { origin: 'https://crash.cookrew.dev', org: 'cookrew', project: 'cookrew-desktop' },
      github: { repo: REPO }
    })
    writeFileSync(path.join(home, 'config.json'), JSON.stringify({ github: { account: ' someone ' }, notify: { as: 'A', to: 'B' } }))
    expect(loadSettings(home)).toMatchObject({ github: { repo: REPO, account: 'someone' }, notify: { as: 'A', to: 'B' } })
  })

  it('a token file that others can read is refused, and its contents are never said', async () => {
    const file = path.join(home, 'glitchtip-read.token')
    if (process.platform === 'win32') {
      // Windows has no mode bits (stat says 0o666 for every file): Everyone,
      // by its well-known SID, is let in on the access list instead.
      execFileSync('icacls', [file, '/grant', '*S-1-1-0:(R)'], { stdio: 'ignore' })
    } else {
      // A file's mode is set as it is made: made again, readable by all.
      rmSync(file)
      writeFileSync(file, READ_TOKEN, { mode: 0o644 })
    }
    expect(await cli('sweep')).toBe(1)
    expect(said.join('\n')).toMatch(process.platform === 'win32' ? /S-1-1-0/ : /chmod 600/)
    expect(said.join('\n')).not.toContain(READ_TOKEN)
  })
})

describe('sweep: GlitchTip into GitHub, and the version manager told', () => {
  it('files the crash, tells the version manager, and keeps nothing pending once it heard', async () => {
    fake.gtIssue(5)
    expect(await cli('sweep')).toBe(0)
    expect(fake.gh.get(1)?.labels).toEqual(['crash'])
    expect(told()).toHaveLength(1)
    const [, , as, , to, flag, message] = told()[0] ?? []
    expect([as, to, flag]).toEqual(['埋点与崩溃上报', '版本经理', '--no-wait'])
    expect(message).toContain('#1')
    expect(message).toContain(`https://github.com/${REPO}/issues/1`)
    expect(message).toContain('show 1')
    expect(message).toContain('Refs #1')
    expect(noticesOf()).toEqual([])
    // gh was asked for that account's token; the token itself is never said.
    expect(fake.runs.find((r) => r[0] === 'gh')).toEqual(['gh', 'auth', 'token', '-u', 'someone'])
    expect(said.join('\n')).not.toContain(GH_TOKEN)
  })

  // 12-22 to 12-25: an agent that had left was told every ten minutes, 4,348 times, into a log.
  it('an agent that is gone is not told for ever: the person gets one note and nothing waits', async () => {
    fake.gtIssue(5)
    fake.agentGone = true
    expect(await cli('sweep')).toBe(0)
    expect(noticesOf()).toEqual([])
    const notes = fake.runs.filter((r) => r[0] === 'osascript')
    expect(notes).toHaveLength(1)
    expect(notes[0].at(-1)).toContain('#1')
    expect(await cli('sweep')).toBe(0)
    expect(fake.runs.filter((r) => r[0] === 'osascript')).toHaveLength(1)
  })

  it('and what no note could be shown for still waits', async () => {
    fake.gtIssue(5)
    fake.agentGone = true
    fake.noteFails = true
    await cli('sweep')
    expect(noticesOf().map((n) => n.number)).toEqual([1])
    fake.noteFails = false
    await cli('sweep')
    expect(noticesOf()).toEqual([])
  })

  it('a notice that could not be delivered (the owner is typing in that card) waits for the next sweep', async () => {
    fake.gtIssue(5)
    fake.cookrewFails = true
    expect(await cli('sweep')).toBe(0)
    expect(noticesOf().map((n) => `${n.kind} #${n.number}`)).toEqual(['filed #1'])
    fake.cookrewFails = false
    expect(await cli('sweep')).toBe(0)
    expect(told()).toHaveLength(2)
    expect(noticesOf()).toEqual([])
  })

  it("never files another project's crash (the smoke test's)", async () => {
    fake.gtIssue(6, { project: 'cookrew-smoke' })
    expect(await cli('sweep')).toBe(0)
    expect(fake.gh.size).toBe(0)
    expect(told()).toEqual([])
  })

  it('--dry-run reads, says what it would write and tell, and writes and tells nothing', async () => {
    fake.gtIssue(5)
    expect(await cli('sweep', '--dry-run')).toBe(0)
    expect(fake.writes).toEqual([])
    expect(told()).toEqual([])
    expect(existsSync(crashIssuesFile(home))).toBe(false)
    expect(existsSync(path.join(home, 'notices.json'))).toBe(false)
    const out = said.join('\n')
    expect(out).toContain('[dry-run] POST')
    expect(out).toContain('[crash] TypeError in openStore')
    expect(out).toContain('would tell 版本经理')
  })

  it('GlitchTip unreachable: says so and fails, files nothing', async () => {
    writeFileSync(path.join(home, 'config.json'), JSON.stringify({ glitchtip: { origin: 'https://elsewhere.test' }, notify: { as: 'A', to: 'B' } }))
    expect(await cli('sweep')).toBe(1)
    expect(fake.gh.size).toBe(0)
  })
})

describe('sweep and Copilot: crash issues and a red CI become Copilot agent tasks (config.json copilot)', () => {
  const withCopilot = (copilot: Json = {}): void => {
    const file = path.join(home, 'config.json')
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as Json), copilot }))
  }
  const taskRuns = (): string[][] => fake.runs.filter((r) => r[0] === 'env')

  it('not configured: no task, and Actions is never asked', async () => {
    fake.gtIssue(5)
    fake.ciRuns.dev = { id: 77, conclusion: 'failure' }
    expect(await cli('sweep')).toBe(0)
    expect(taskRuns()).toEqual([])
    expect([...fake.gh.values()].map((i) => i.labels)).toEqual([['crash']])
  })

  // 12-07 to 12-25: 62 tasks for red CI, none merged. The agent that pushed is told instead (ci-tell.ts).
  it('a red CI starts no task by itself, nor does one that waited from when it did; a crash still does', async () => {
    withCopilot()
    fake.gtIssue(5)
    fake.ciRuns.dev = { id: 77, conclusion: 'failure' }
    const waited = { key: 'ci:dev:70', kind: 'ci', number: 300, title: '[ci] CI fails on dev', url: 'https://x/300' }
    writeFileSync(path.join(home, 'copilot.json'), JSON.stringify({ started: [], waiting: [waited], ci: {} }))
    expect(await cli('sweep')).toBe(0)
    expect(fake.gh.get(2)).toMatchObject({ title: '[ci] CI fails on dev', labels: ['ci-failure'] })
    const book = JSON.parse(readFileSync(path.join(home, 'copilot.json'), 'utf8')) as { started: { key: string }[]; waiting: unknown[] }
    expect(book.started.map((t) => t.key)).toEqual(['crash:#1'])
    expect(book.waiting).toEqual([])
  })

  it('a new crash and a red dev: one ci-failure issue, two tasks as the bridge gh account, against dev; booked', async () => {
    withCopilot({ ci: true })
    fake.gtIssue(5)
    fake.ciRuns.dev = { id: 77, conclusion: 'failure' }
    fake.ciRuns.main = { id: 78, conclusion: 'success' }
    expect(await cli('sweep')).toBe(0)
    expect(fake.gh.get(2)).toMatchObject({ title: '[ci] CI fails on dev', labels: ['ci-failure'] })
    expect(taskRuns()).toHaveLength(2)
    for (const r of taskRuns()) {
      expect(r.slice(0, 6)).toEqual(['env', `GH_CONFIG_DIR=${path.join(home, 'gh')}`, 'gh', 'agent-task', 'create', '-R'])
      expect(r.slice(6, 9)).toEqual([REPO, '--base', 'dev'])
    }
    expect(fake.tasks[0]).toContain(`https://github.com/${REPO}/issues/1`)
    expect(fake.tasks[0]).toContain('Refs #1')
    expect(fake.tasks[1]).toContain('#2')
    // The task files are gone; the book has both.
    expect(existsSync(path.join(home, 'copilot-task.md'))).toBe(false)
    const book = JSON.parse(readFileSync(path.join(home, 'copilot.json'), 'utf8')) as { started: { key: string; task: string }[] }
    expect(book.started.map((t) => t.key)).toEqual(['crash:#1', 'ci:dev:77'])
    // The next sweep: nothing new, no task.
    expect(await cli('sweep')).toBe(0)
    expect(taskRuns()).toHaveLength(2)
  })

  it('a task gh could not start waits for the next sweep', async () => {
    withCopilot()
    fake.gtIssue(5)
    fake.taskFails = true
    expect(await cli('sweep')).toBe(0)
    fake.taskFails = false
    expect(await cli('sweep')).toBe(0)
    expect(fake.tasks).toHaveLength(1)
  })

  it('--dry-run starts nothing and writes no book', async () => {
    withCopilot()
    fake.gtIssue(5)
    expect(await cli('sweep', '--dry-run')).toBe(0)
    expect(taskRuns()).toEqual([])
    expect(existsSync(path.join(home, 'copilot.json'))).toBe(false)
    expect(said.join('\n')).toMatch(/\[dry-run\] would start a Copilot task/)
  })

  it('odd caps are refused at the start', async () => {
    withCopilot({ perDay: 0 })
    expect(await cli('sweep')).toBe(1)
    expect(said.join('\n')).toMatch(/copilot\.perDay/)
  })
})

describe('notices', () => {
  const event = (kind: 'filed' | 'regression', number: number) => ({ kind, number, title: 't', url: `u${number}`, glitchtipId: number + 100 })

  it('one notice per issue and kind, at most 50 waiting', () => {
    const once = mergeNotices([], [event('filed', 1), event('filed', 1), event('regression', 1)], 'now')
    expect(once.map((n) => `${n.kind} #${n.number}`)).toEqual(['filed #1', 'regression #1'])
    const many = mergeNotices([], Array.from({ length: 70 }, (_, i) => event('filed', i + 1)), 'now')
    expect(many).toHaveLength(50)
    expect(many[0]?.number).toBe(21)
  })

  it('what was delivered goes; what was not stays, in order', async () => {
    const pending = mergeNotices([], [event('filed', 1), event('filed', 2), event('regression', 3)], 'now')
    const left = await deliverNotices(pending, async (n) => n.number !== 2)
    expect(left.map((n) => n.number)).toEqual([2])
  })
})

describe('show: the whole report, for the fixer, on this machine only', () => {
  it('by the GitHub issue: message, frames, steps, the note — and a warning that it is private', async () => {
    fake.gtIssue(7)
    fake.ghIssue(12, { gtId: 7 })
    expect(await cli('show', '#12')).toBe(0)
    const out = said.join('\n')
    expect(out).toMatch(/private/i)
    expect(out).toContain('TypeError: cannot open ~/.cookrew/store for [email]')
    expect(out.indexOf('openStore')).toBeLessThan(out.indexOf('boot')) // innermost first
    expect(out).toContain('terminal_opened')
    expect(out).toContain('{"state":"resume"}')
    expect(out).toContain('it stopped while I typed into a card')
    expect(out).toContain(`${GT}/cookrew/issues/7`)
    expect(fake.writes).toEqual([])
  })

  it('by GlitchTip id (gt:7), and a non-crash issue is refused', async () => {
    fake.gtIssue(7)
    expect(await cli('show', 'gt:7')).toBe(0)
    fake.ghIssue(13)
    said = []
    expect(await cli('show', '13')).toBe(1)
    expect(said.join('\n')).toMatch(/no GlitchTip marker/)
  })
})

describe('versions compare as semver: a prerelease is before its release (#141)', () => {
  const cmp = (a: string, b: string): number => {
    const x = versionIn(a)
    const y = versionIn(b)
    if (x === null || y === null) throw new Error(`not a version: ${a} ${b}`)
    return Math.sign(compareVersions(x, y))
  }

  it('orders releases, previews and their identifiers', () => {
    const ordered = [
      'cookrew@0.7.7',
      '0.7.8-alpha',
      '0.7.8-preview.9',
      '0.7.8-preview.202612041722',
      'cookrew@0.7.8-preview.202612050142',
      'v0.7.8',
      '0.7.9-preview.1',
      '0.7.10',
      '1.0.0-rc.1',
      '1.0.0'
    ]
    for (let i = 0; i < ordered.length; i++) {
      for (let j = 0; j < ordered.length; j++) {
        expect(`${ordered[i]} ? ${ordered[j]} = ${cmp(ordered[i] ?? '', ordered[j] ?? '')}`).toBe(
          `${ordered[i]} ? ${ordered[j]} = ${Math.sign(i - j)}`
        )
      }
    }
  })

  it('the same version in its three spellings is equal; a numeric identifier is before an alphanumeric one', () => {
    expect(cmp('cookrew@0.7.8', 'v0.7.8')).toBe(0)
    expect(cmp('0.7.8', 'cookrew@0.7.8')).toBe(0)
    expect(cmp('0.7.8-preview.1', 'cookrew@0.7.8-preview.1')).toBe(0)
    expect(cmp('0.7.8-1', '0.7.8-a')).toBe(-1)
    expect(cmp('0.7.8-preview', '0.7.8-preview.1')).toBe(-1)
  })
})

describe('isPipelineVersion: only what the release pipeline stamps counts (#141)', () => {
  it('a tag x.y.z or a preview x.y.z-preview.<UTC minute>; nothing else', () => {
    for (const yes of ['0.7.8', 'v0.7.8', 'cookrew@0.7.8', 'cookrew@0.7.8-preview.202612041722', '0.7.10-preview.202612050658']) {
      expect(`${yes} ${isPipelineVersion(yes)}`).toBe(`${yes} true`)
    }
    for (const no of ['cookrew@0.7.10-demo.1205', '0.7.10-dev', '0.7.8-preview.1', '0.7.8-preview.2026120417', '0.7.8-preview.202612041722.1', '0.7.8-rc.1', 'main', '?', '']) {
      expect(`${no} ${isPipelineVersion(no)}`).toBe(`${no} false`)
    }
  })
})

describe('ship: after a release, its fixed crashes are closed and resolved', () => {
  beforeEach(() => {
    fake.gtIssue(7) // last seen in 0.7.5
    fake.gtIssue(8, { release: 'cookrew@0.7.6' }) // seen in the version that was to fix it
    fake.ghIssue(12, { gtId: 7 })
    fake.ghIssue(13, { labels: ['bug'] })
    fake.ghIssue(14, { gtId: 8 })
  })

  it('milestone, a comment, closed as completed; GlitchTip resolved in its last broken release', async () => {
    expect(await cli('ship', '0.7.6', '--issues', '12,13,14')).toBe(2) // 2: something needs a look (#14)
    const fixed = fake.gh.get(12)
    expect(fake.milestones).toEqual([{ number: 1, title: '0.7.6' }])
    expect(fixed).toMatchObject({ state: 'closed', stateReason: 'completed', milestone: 1 })
    expect(fixed?.comments[0]).toContain('Fixed in `cookrew@0.7.6`')
    expect(fixed?.comments[0]).toContain('`cookrew@0.7.5`')
    expect(fake.gt.get(7)?.issue).toMatchObject({ status: 'resolved', statusDetails: { inRelease: 'cookrew@0.7.5' } })
    // Not a crash issue: left alone. Seen in 0.7.6 already: the fix may not hold, so it stays open.
    expect(fake.gh.get(13)).toMatchObject({ state: 'open', comments: [] })
    expect(fake.gh.get(14)).toMatchObject({ state: 'open', comments: [] })
    expect(fake.gt.get(8)?.issue.status).toBe('unresolved')
    expect(said.join('\n')).toMatch(/#14.*cookrew@0\.7\.6/)
  })

  it('finds its issues in the release commits (Refs #N), and a dry run writes nothing', async () => {
    fake.git = {
      'tag --list v* --sort=-v:refname': 'v0.7.6\nv0.7.6-preview.1\nv0.7.5\nv0.7.4\n',
      'log v0.7.5..v0.7.6 --format=%B%x00': 'fix(daemon): the store opens once\n\nRefs #12\n\x00feat: x\n\nFixes #99\n\x00'
    }
    expect(await cli('ship', 'v0.7.6', '--repo-dir', '/repo', '--dry-run')).toBe(0)
    expect(fake.writes).toEqual([])
    expect(said.join('\n')).toMatch(/\[dry-run\] #12/)
    expect(fake.runs.filter((r) => r[0] === 'git').map((r) => r[2])).toEqual(['/repo', '/repo'])
  })

  // Crash issue #141 (2026-12-05): last seen in cookrew@0.7.8-preview.202612041722, a preview
  // from before the fix; `ship 0.7.8` read the preview as 0.7.8 itself and left #141 open.
  it("a preview of the release is before it: an issue last seen there is closed (#141's case)", async () => {
    fake.gtIssue(9, { release: 'cookrew@0.7.8-preview.202612041722' })
    fake.ghIssue(15, { gtId: 9 })
    expect(await cli('ship', '0.7.8', '--issues', '15')).toBe(0)
    expect(fake.gh.get(15)).toMatchObject({ state: 'closed', stateReason: 'completed' })
    expect(fake.gt.get(9)?.issue).toMatchObject({ status: 'resolved', statusDetails: { inRelease: 'cookrew@0.7.8-preview.202612041722' } })
    // A preview of a LATER release has the fix in it, so a crash there still means it did not hold.
    fake.gtIssue(10, { release: 'cookrew@0.7.9-preview.202612060101' })
    fake.ghIssue(16, { gtId: 10 })
    expect(await cli('ship', '0.7.8', '--issues', '16')).toBe(2)
    expect(fake.gh.get(16)).toMatchObject({ state: 'open', comments: [] })
  })

  // #141 again: last seen in cookrew@0.7.10-demo.1205 (a demo copy), which is no release to judge a fix by.
  it('last seen only in a build the pipeline did not make: that does not keep the issue open', async () => {
    fake.gtIssue(11, { release: 'cookrew@0.7.10-demo.1205' })
    fake.ghIssue(17, { gtId: 11 })
    expect(await cli('ship', '0.7.8', '--issues', '17')).toBe(0)
    expect(fake.gh.get(17)).toMatchObject({ state: 'closed', stateReason: 'completed' })
    expect(fake.gh.get(17)?.comments[0]).toContain('not a release build')
    expect(said.join('\n')).toMatch(/#17.*cookrew@0\.7\.10-demo\.1205.*not a release build/)
  })

  it('refsIn reads Refs #N in its forms, and nothing else', () => {
    expect(refsIn('Refs #12\nrefs: #3, #4\nRefs #15 and #16\nFixes #9\npreferences #7\nRefs #3')).toEqual([3, 4, 12, 15, 16])
  })
})
