/**
 * COPILOT TASKS — the crash bridge hands work to GitHub's Copilot coding agent
 * (github.com/<repo>/agents), paid from the Copilot quota of the account the
 * bridge runs `gh agent-task create` as (owner's decision 2026-12-06).
 *
 * What becomes a task:
 * - each crash issue the sweep files, and each regression it reopens;
 * - with `ci: true` only, a red `ci.yml` push run on dev or main.
 *
 * Either way a red run gets one `ci-failure` issue per branch (later red runs
 * comment on it; a green run closes it).
 *
 * Caps (owner, 2026-12-06): at most perDay tasks a UTC day and perMonth a UTC
 * month. Past a cap, or when a task can't be started, the want waits in the book
 * and goes first at the next sweep. A task's agent sees only the public issue
 * (the crash summary), never GlitchTip's private report; its pull request goes
 * to the version manager like any other, against `base` (dev).
 */

export interface CopilotSettings {
  readonly perDay: number
  readonly perMonth: number
  /** The branch the agent's pull request targets. */
  readonly base: string
  /** Branches whose red CI becomes a task. */
  readonly branches: readonly string[]
  /** The workflow file whose push runs are watched. */
  readonly workflow: string
  /**
   * Start a task for a red CI too. Off unless asked for: 62 were started from 2026-12-07 to
   * 12-25 and none was merged; the agent that pushed is told instead (ci-tell.ts).
   */
  readonly ci: boolean
}

export const COPILOT_DEFAULTS: CopilotSettings = { perDay: 5, perMonth: 300, base: 'dev', branches: ['dev', 'main'], workflow: 'ci.yml', ci: false }

export interface CopilotWant {
  /** Once per key: `crash:#N`, `regression:#N:<day>`, `ci:<branch>:<run id>`. */
  readonly key: string
  readonly kind: 'crash' | 'regression' | 'ci'
  readonly number: number
  readonly title: string
  readonly url: string
}

export interface StartedTask {
  readonly key: string
  readonly kind: CopilotWant['kind']
  readonly number: number
  /** ISO time it was started: the caps count these. */
  readonly at: string
  /** What `gh agent-task create` answered (the task's or pull request's URL). */
  readonly task: string
}

export interface CopilotBook {
  started: StartedTask[]
  waiting: CopilotWant[]
  /** Per branch, the last CI run already handled. */
  ci: Record<string, number>
}

const KEPT = 400
const WAITING_KEPT = 50
export const CI_LABEL = 'ci-failure'
const ciMarker = (branch: string): string => `<!-- cookrew-ci-failure branch=${branch} -->`

export const emptyBook = (): CopilotBook => ({ started: [], waiting: [], ci: {} })

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const KINDS = ['crash', 'regression', 'ci'] as const
const isKind = (v: unknown): v is CopilotWant['kind'] => (KINDS as readonly unknown[]).includes(v)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

/** The book from its file's text; anything odd reads as an empty book. */
export function readBook(text: string): CopilotBook {
  let raw: Json
  try {
    raw = obj(JSON.parse(text))
  } catch {
    return emptyBook()
  }
  const started: StartedTask[] = []
  for (const t of list(raw.started).map(obj)) {
    if (str(t.key) === '' || !isKind(t.kind) || !isNumber(t.number) || Number.isNaN(Date.parse(str(t.at)))) return emptyBook()
    started.push({ key: str(t.key), kind: t.kind, number: t.number, at: str(t.at), task: str(t.task) })
  }
  const waiting: CopilotWant[] = []
  if (raw.waiting !== undefined && !Array.isArray(raw.waiting)) return emptyBook()
  for (const w of list(raw.waiting).map(obj)) {
    if (str(w.key) === '' || !isKind(w.kind) || !isNumber(w.number)) return emptyBook()
    waiting.push({ key: str(w.key), kind: w.kind, number: w.number, title: str(w.title), url: str(w.url) })
  }
  const ci: Record<string, number> = {}
  for (const [branch, id] of Object.entries(obj(raw.ci))) if (isNumber(id)) ci[branch] = id
  return { started, waiting, ci }
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7)

/** Tasks still allowed today and this month (UTC). */
export function roomLeft(book: CopilotBook, s: CopilotSettings, now: number): { day: number; month: number } {
  const day = book.started.filter((t) => t.at.slice(0, 10) === dayOf(now)).length
  const month = book.started.filter((t) => t.at.slice(0, 7) === monthOf(now)).length
  return { day: Math.max(0, s.perDay - day), month: Math.max(0, s.perMonth - month) }
}

/** What the agent is asked to do. Public: it names the issue, nothing from GlitchTip. */
export function taskText(want: CopilotWant, repo: string, base: string): string {
  const n = want.number
  const rules = [
    `- Open the pull request against \`${base}\`. In every commit message write \`Refs #${n}\`, not \`Fixes #${n}\`: the issue is closed after the release that carries the fix, by the release tooling.`,
    '- Do not change `.github/`, `package.json`/`package-lock.json` dependencies, `scripts/`, version numbers or release files.',
    '- Never skip, delete or weaken a test to make a check pass. If you cannot find the cause, say so in the pull request instead of guessing.',
    '- Keep the change small and say in the pull request what caused the failure and how the test shows it is fixed.'
  ]
  if (want.kind === 'ci') {
    return [
      `CI is red on a protected branch of ${repo}: ${want.url} (#${n}) has the failing run, jobs and steps.`,
      '',
      'Find the cause in the failing job and fix the code so the run goes green. If a test is flaky, make it deterministic rather than retrying it.',
      '',
      ...rules
    ].join('\n')
  }
  return [
    `${want.kind === 'regression' ? 'A crash came back after its fix' : 'A crash reported by the desktop app'} in ${repo}: ${want.url} (#${n}, "${want.title}").`,
    '',
    'The issue holds the public summary: the error type, the version, how often, and the top stack frames in our code. Fix the cause:',
    '- First write a test that fails because of this crash, then the fix that makes it pass.',
    ...rules
  ].join('\n')
}

/**
 * Starts what it may, oldest first (what waited, then what is new); books each
 * task it started. `start` answers the task's URL, or null when it could not.
 */
export async function startTasks(o: {
  readonly wants: readonly CopilotWant[]
  readonly book: CopilotBook
  readonly s: CopilotSettings
  readonly now: number
  readonly dryRun: boolean
  readonly say: (line: string) => void
  readonly start: (want: CopilotWant) => Promise<string | null>
}): Promise<CopilotBook> {
  const book: CopilotBook = { started: [...o.book.started], waiting: [], ci: { ...o.book.ci } }
  const done = new Set(book.started.map((t) => t.key))
  const queue: CopilotWant[] = []
  for (const w of [...o.book.waiting, ...o.wants]) {
    if (done.has(w.key) || queue.some((q) => q.key === w.key)) continue
    // One that waited from when red CI still started tasks: not started later either.
    if (w.kind === 'ci' && !o.s.ci) continue
    queue.push(w)
  }
  if (o.dryRun) {
    let { day, month } = roomLeft(book, o.s, o.now)
    for (const w of queue) {
      if (day > 0 && month > 0) {
        o.say(`[dry-run] would start a Copilot task for #${w.number} (${w.kind})`)
        day -= 1
        month -= 1
      } else o.say(`[dry-run] #${w.number} would wait: no room under the caps`)
    }
    return o.book
  }
  let capped = false
  for (const w of queue) {
    const room = roomLeft(book, o.s, o.now)
    if (room.day === 0 || room.month === 0) {
      if (!capped) {
        const used = room.day === 0 ? `${o.s.perDay} of ${o.s.perDay} today` : `${o.s.perMonth} of ${o.s.perMonth} this month`
        o.say(`[copilot] ${used}: #${w.number} and the rest wait`)
        capped = true
      }
      book.waiting.push(w)
      continue
    }
    const task = await o.start(w)
    if (task === null) {
      o.say(`[copilot] could not start a task for #${w.number}: next sweep`)
      book.waiting.push(w)
      continue
    }
    book.started.push({ key: w.key, kind: w.kind, number: w.number, at: new Date(o.now).toISOString(), task })
    o.say(`[copilot] task for #${w.number} (${w.kind}): ${task}`)
  }
  book.started = book.started.slice(-KEPT)
  book.waiting = book.waiting.slice(-WAITING_KEPT)
  return book
}

/** GitHub's API under the repository (`/issues`, `/actions/...`), with the bridge's token. */
export type RepoApi = (pathname: string, method?: string, body?: unknown) => Promise<unknown>

/**
 * A red push run of the workflow on a watched branch: its issue (one per branch,
 * found by its marker) and a want for a task. A newer red run comments; a green
 * one closes the issue. Cancelled or unfinished runs change nothing.
 */
export async function ciWants(o: {
  readonly gh: RepoApi
  readonly repo: string
  readonly s: CopilotSettings
  readonly book: CopilotBook
  readonly say: (line: string) => void
}): Promise<{ wants: CopilotWant[]; book: CopilotBook }> {
  const book: CopilotBook = { ...o.book, ci: { ...o.book.ci } }
  const wants: CopilotWant[] = []
  let open: Json[] | null = null
  const openIssues = async (): Promise<Json[]> => {
    open ??= list(await o.gh(`/issues?labels=${CI_LABEL}&state=open&per_page=100`, 'GET')).map(obj)
    return open
  }
  for (const branch of o.s.branches) {
    const runs = list(obj(await o.gh(`/actions/workflows/${o.s.workflow}/runs?branch=${encodeURIComponent(branch)}&event=push&status=completed&per_page=1`, 'GET')).workflow_runs).map(obj)
    const latest = runs[0]
    if (latest === undefined || !isNumber(latest.id)) continue
    const id = latest.id
    const conclusion = str(latest.conclusion)
    const sha = str(latest.head_sha).slice(0, 8)
    const runUrl = str(latest.html_url)
    const issue = (await openIssues()).find((i) => str(i.body).includes(ciMarker(branch)))
    const number = issue === undefined ? null : Number(issue.number)
    if (conclusion === 'success') {
      if (number !== null && isNumber(number)) {
        await o.gh(`/issues/${number}/comments`, 'POST', { body: `Green again on \`${branch}\` at \`${sha}\`: ${runUrl}` })
        await o.gh(`/issues/${number}`, 'PATCH', { state: 'closed', state_reason: 'completed' })
        o.say(`[ci] ${branch} is green again: #${number} closed`)
      }
      book.ci[branch] = id
      continue
    }
    if (conclusion !== 'failure' && conclusion !== 'timed_out') continue
    if (book.ci[branch] === id) continue
    book.ci[branch] = id
    if (number !== null && isNumber(number)) {
      await o.gh(`/issues/${number}/comments`, 'POST', { body: `Still red on \`${branch}\` at \`${sha}\`: ${runUrl}` })
      o.say(`[ci] ${branch} still red (run ${id}): commented on #${number}`)
      continue
    }
    const jobs = list(obj(await o.gh(`/actions/runs/${id}/jobs?filter=latest&per_page=100`, 'GET')).jobs).map(obj)
    const failed = jobs
      .filter((j) => str(j.conclusion) === 'failure' || str(j.conclusion) === 'timed_out')
      .map((j) => {
        const steps = list(j.steps).map(obj).filter((st) => str(st.conclusion) === 'failure').map((st) => str(st.name))
        return `- \`${str(j.name)}\`${steps.length === 0 ? '' : `: ${steps.map((x) => `\`${x}\``).join(', ')}`}`
      })
    const title = `[ci] CI fails on ${branch}`
    const body = [
      `\`${o.s.workflow}\` failed on \`${branch}\` at \`${sha}\`: ${runUrl}`,
      '',
      'Failing jobs:',
      ...(failed.length === 0 ? ['- (none named: see the run)'] : failed),
      '',
      `${o.s.ci ? 'A Copilot task is started for this by the crash bridge; this' : 'This'} issue closes itself when the branch is green again.`,
      '',
      ciMarker(branch)
    ].join('\n')
    const made = obj(await o.gh('/issues', 'POST', { title, body, labels: [CI_LABEL] }))
    if (!isNumber(made.number)) continue
    o.say(`[ci] ${branch} red (run ${id}): filed #${made.number}`)
    if (o.s.ci) wants.push({ key: `ci:${branch}:${id}`, kind: 'ci', number: made.number, title, url: str(made.html_url) || `https://github.com/${o.repo}/issues/${made.number}` })
  }
  return { wants, book }
}
