import { describe, expect, it } from 'vitest'
import {
  ciWants,
  emptyBook,
  readBook,
  roomLeft,
  startTasks,
  taskText,
  type CopilotBook,
  type CopilotSettings,
  type CopilotWant
} from '../registry/src/copilot-tasks'

/**
 * COPILOT TASKS (registry/src/copilot-tasks.ts): the crash bridge hands each new
 * crash issue, each regression and each red dev/main CI to a GitHub Copilot agent
 * task, paid from the account's Copilot quota, within a daily and a monthly cap.
 */

const S: CopilotSettings = { perDay: 5, perMonth: 300, base: 'dev', branches: ['dev', 'main'], workflow: 'ci.yml', ci: true }
const REPO = 'cookrew/cookrew-app'
const DAY = Date.parse('2026-12-06T10:00:00Z')

const crash = (number: number, kind: CopilotWant['kind'] = 'crash'): CopilotWant => ({
  key: `${kind}:#${number}`,
  kind,
  number,
  title: `[crash] TypeError ${number}`,
  url: `https://github.com/${REPO}/issues/${number}`
})

const run = async (wants: CopilotWant[], book: CopilotBook, opts: { now?: number; fail?: number[]; dryRun?: boolean } = {}) => {
  const started: number[] = []
  const said: string[] = []
  const next = await startTasks({
    wants,
    book,
    s: S,
    now: opts.now ?? DAY,
    dryRun: opts.dryRun ?? false,
    say: (line) => said.push(line),
    start: async (want) => {
      if (opts.fail?.includes(want.number)) return null
      started.push(want.number)
      return `https://github.com/${REPO}/pull/${900 + want.number}`
    }
  })
  return { next, started, said }
}

describe('startTasks: one Copilot task per issue, within the caps', () => {
  it('starts a task for each new crash issue and books it; the same issue twice is one task', async () => {
    const { next, started } = await run([crash(1), crash(2), crash(1)], emptyBook())
    expect(started).toEqual([1, 2])
    expect(next.started.map((t) => `${t.key} ${t.task}`)).toEqual([
      `crash:#1 https://github.com/${REPO}/pull/901`,
      `crash:#2 https://github.com/${REPO}/pull/902`
    ])
    const again = await run([crash(1)], next)
    expect(again.started).toEqual([])
  })

  it('at most perDay a day: the rest wait, and go first the next day', async () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => crash(n))
    const day1 = await run(seven, emptyBook())
    expect(day1.started).toEqual([1, 2, 3, 4, 5])
    expect(day1.next.waiting.map((w) => w.number)).toEqual([6, 7])
    expect(day1.said.join('\n')).toMatch(/5 of 5 today/)
    const day2 = await run([crash(8)], day1.next, { now: DAY + 86_400_000 })
    expect(day2.started).toEqual([6, 7, 8])
    expect(day2.next.waiting).toEqual([])
  })

  it('at most perMonth a month, counted in UTC months', async () => {
    const book = emptyBook()
    for (let i = 0; i < 300; i++) book.started.push({ key: `old:${i}`, kind: 'crash', number: 1000 + i, at: '2026-12-01T00:00:00.000Z', task: '' })
    const full = await run([crash(1)], book)
    expect(full.started).toEqual([])
    expect(full.said.join('\n')).toMatch(/300 of 300 this month/)
    const january = await run([], full.next, { now: Date.parse('2027-01-01T00:30:00Z') })
    expect(january.started).toEqual([1])
  })

  it('a task that could not be started waits for the next sweep and is not counted', async () => {
    const { next, started } = await run([crash(1), crash(2)], emptyBook(), { fail: [1] })
    expect(started).toEqual([2])
    expect(next.waiting.map((w) => w.number)).toEqual([1])
    expect(roomLeft(next, S, DAY)).toEqual({ day: 4, month: 299 })
  })

  it('--dry-run says what it would start and books nothing', async () => {
    const { next, started, said } = await run([crash(1)], emptyBook(), { dryRun: true })
    expect(started).toEqual([])
    expect(next).toEqual(emptyBook())
    expect(said.join('\n')).toMatch(/\[dry-run\] would start a Copilot task for #1/)
  })

  it('a regression is a task of its own, though the issue had one before', async () => {
    const first = await run([crash(1)], emptyBook())
    const back = await run([{ ...crash(1, 'regression'), key: 'regression:#1:2026-12-07' }], first.next, { now: DAY + 86_400_000 })
    expect(back.started).toEqual([1])
  })
})

describe('taskText: what the agent is told', () => {
  it('a crash: the issue, a failing test first, Refs not Fixes, the PR against dev, nothing private', () => {
    const text = taskText(crash(141), REPO, 'dev')
    expect(text).toContain(`https://github.com/${REPO}/issues/141`)
    expect(text).toMatch(/test that fails/i)
    expect(text).toContain('Refs #141')
    expect(text).toMatch(/not .Fixes #141./)
    expect(text).toMatch(/\.github\//)
    expect(text).not.toMatch(/glitchtip\.token|crash\.cookrew\.dev\/api/i)
  })

  it('a red CI: the run, make it green by fixing the cause, never by weakening a test', () => {
    const text = taskText({ key: 'ci:dev:77', kind: 'ci', number: 150, title: '[ci] CI fails on dev', url: `https://github.com/${REPO}/issues/150` }, REPO, 'dev')
    expect(text).toContain('#150')
    expect(text).toMatch(/skip|weaken/i)
  })
})

describe('ciWants: a red dev or main becomes one issue and one task', () => {
  type Call = { path: string; method: string; body?: unknown }
  const world = (runs: Record<string, { id: number; conclusion: string; sha: string }>, openIssues: Array<{ number: number; body: string }> = []) => {
    const calls: Call[] = []
    let made = 200
    const gh = async (p: string, method = 'GET', body?: unknown): Promise<unknown> => {
      calls.push({ path: p, method, body })
      const branch = /branch=([a-z]+)/.exec(p)?.[1]
      if (p.startsWith('/actions/workflows/ci.yml/runs') && branch !== undefined) {
        const r = runs[branch]
        return { workflow_runs: r === undefined ? [] : [{ id: r.id, conclusion: r.conclusion, head_sha: r.sha, html_url: `https://github.com/${REPO}/actions/runs/${r.id}` }] }
      }
      if (/^\/actions\/runs\/\d+\/jobs/.test(p)) {
        return { jobs: [{ name: 'test (macos)', conclusion: 'failure', steps: [{ name: 'go test', conclusion: 'failure' }, { name: 'setup', conclusion: 'success' }] }, { name: 'lint', conclusion: 'success', steps: [] }] }
      }
      if (p.startsWith('/issues?') && method === 'GET') return openIssues.map((i) => ({ ...i, html_url: `https://github.com/${REPO}/issues/${i.number}`, title: 't' }))
      if (p === '/issues' && method === 'POST') return { number: ++made, html_url: `https://github.com/${REPO}/issues/${made}` }
      return {}
    }
    return { gh, calls }
  }
  const go = (w: ReturnType<typeof world>, book = emptyBook(), s = S) => ciWants({ gh: w.gh, repo: REPO, s, book, say: () => {} })

  it('dev red: one issue labelled ci-failure with the failing job and step, and one want', async () => {
    const w = world({ dev: { id: 77, conclusion: 'failure', sha: 'abcdef1234' }, main: { id: 78, conclusion: 'success', sha: 'x' } })
    const { wants, book } = await go(w)
    const made = w.calls.filter((c) => c.method === 'POST' && c.path === '/issues')
    expect(made).toHaveLength(1)
    const body = made[0]?.body as { title: string; body: string; labels: string[] }
    expect(body.title).toBe('[ci] CI fails on dev')
    expect(body.labels).toEqual(['ci-failure'])
    expect(body.body).toContain('test (macos)')
    expect(body.body).toContain('go test')
    expect(body.body).toContain('actions/runs/77')
    expect(body.body).toContain('<!-- cookrew-ci-failure branch=dev -->')
    expect(wants.map((x) => `${x.key} #${x.number}`)).toEqual(['ci:dev:77 #201'])
    expect(book.ci.dev).toBe(77)
    // The same red run again: nothing new.
    const again = await go(w, book)
    expect(again.wants).toEqual([])
    expect(w.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('without ci: the issue all the same, promising no task, and no want', async () => {
    const w = world({ dev: { id: 77, conclusion: 'failure', sha: 'abcdef1234' } })
    const { wants, book } = await go(w, emptyBook(), { ...S, ci: false })
    const made = w.calls.filter((c) => c.method === 'POST' && c.path === '/issues').map((c) => (c.body as { body: string }).body)
    expect(made).toHaveLength(1)
    expect(made[0]).not.toContain('Copilot')
    expect(made[0]).toContain('This issue closes itself')
    expect(wants).toEqual([])
    expect(book.ci.dev).toBe(77)
  })

  it('still red at a newer run, issue open: a comment, no second issue, no second task', async () => {
    const w = world({ dev: { id: 80, conclusion: 'failure', sha: 'b' } }, [{ number: 201, body: 'x <!-- cookrew-ci-failure branch=dev --> y' }])
    const book = emptyBook()
    book.ci.dev = 77
    const { wants } = await go(w, book)
    expect(wants).toEqual([])
    expect(w.calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/issues/201/comments'])
  })

  it('green again: its open issue gets a comment and is closed', async () => {
    const w = world({ dev: { id: 81, conclusion: 'success', sha: 'c0ffee99' } }, [{ number: 201, body: '<!-- cookrew-ci-failure branch=dev -->' }])
    await go(w)
    expect(w.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`)).toEqual(['POST /issues/201/comments', 'PATCH /issues/201'])
    expect(w.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ state: 'closed', state_reason: 'completed' })
  })

  it('cancelled or still running: nothing', async () => {
    const w = world({ dev: { id: 82, conclusion: 'cancelled', sha: 'd' } })
    const { wants } = await go(w)
    expect(wants).toEqual([])
    expect(w.calls.filter((c) => c.method !== 'GET')).toEqual([])
  })
})

describe('readBook', () => {
  it('anything odd reads as an empty book', () => {
    expect(readBook('nope')).toEqual(emptyBook())
    expect(readBook('{"started":[{"key":1}],"waiting":"x"}')).toEqual(emptyBook())
  })
})
