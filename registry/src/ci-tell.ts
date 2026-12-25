import path from 'node:path'
import { emptyBook, fetchRun, finishedRuns, foldRun, type RedBook, type StandingRed } from '../../scripts/ci-new-red.mjs'

/**
 * A NEW RED GOES BACK TO THE AGENT WHOSE CHANGE IT CAME WITH. CI reports beside a
 * release and holds nothing, so somebody has to read the report. The crash bridge's
 * sweep (crash-issues-cli.ts) reads dev's and main's finished runs, asks
 * scripts/ci-new-red.mjs which reds are new, and tells one agent, once:
 *
 *   - whose: the commits between the last run that had the test green and this one;
 *     of those, the ones that bear on it: that touch the failing test or a file it
 *     imports, for a native test native/, for a type error the names it quotes. When
 *     none does and all are one agent's, it is told just that. When that leaves no
 *     one agent, nobody is guessed: the person gets one desktop note;
 *   - once: the same test or type error on another branch or system is the same red;
 *   - again: only when that agent has since pushed something that bears on it and it
 *     is still red, three times in all. "Not mine" and other work end it;
 *   - never about old news: not a red older than a day when first read, not one on
 *     main that dev has shown fixed, and not while a commit that bears on it is on
 *     dev and has not been judged (HOLD_MS at most).
 *
 * The book is saved after every message and every branch: a read that fails later
 * costs that branch this sweep, and sends nothing twice.
 */

export const TELLS_MOST = 3
export const OLD_MS = 24 * 60 * 60 * 1000
/** How long a red waits for the run of a commit that may have mended it. */
export const HOLD_MS = 60 * 60 * 1000
/** Where work lands first: what is fixed there is on its way to every other branch. */
const LEAD = 'dev'
const LOOK_BACK = 20
/** Runs read the first time, to learn what is already red. Nobody is told of those. */
const FIRST_LOOK = 5
/** More commits than this between green and red, and no one agent can be named. */
const COMMITS_MOST = 40

export interface CiTellDeps {
  /** One read of GitHub's API (`gh api <path>`): its text. */
  readonly api: (path: string, options?: { log?: boolean }) => string
  /** The card of the agent that made the commit, or null (ci-pushers.ts). */
  readonly who: (subject: string, committedAt: number) => string | null
  /** One message to an agent by card id (`cookrew tell`); false when it could not be posted. */
  readonly tell: (card: string, key: string, text: string) => Promise<boolean>
  /** One line to the person, on the desktop; false when it could not be shown. */
  readonly note: (text: string) => Promise<boolean>
  /** Keeps the book, after every message and every branch. */
  readonly save: (book: CiTellBook) => void
  readonly now: () => number
  readonly say: (line: string) => void
}

interface Told {
  /** null: nobody is told of it any more. */
  readonly card: string | null
  readonly times: number
  /** The run it had failed in when last told, and that run's commit: only a push after it, seen red again, is news. */
  readonly run: number
  readonly sha: string
}
export interface CiTellBook {
  readonly v: 2
  readonly branches: Readonly<Record<string, RedBook>>
  /** By the red's key alone: one test is one red, whichever branch and system shows it. */
  readonly told: Readonly<Record<string, Told>>
}
export const emptyCiBook = (): CiTellBook => ({ v: 2, branches: {}, told: {} })

export function readCiBook(text: string): CiTellBook {
  try {
    const raw = JSON.parse(text) as { v?: number; branches?: Record<string, RedBook>; told?: Record<string, Told> }
    if (![raw.branches, raw.told].every((part) => typeof part === 'object' && part !== null)) return emptyCiBook()
    const { branches, told } = raw as { branches: Record<string, RedBook>; told: Record<string, Told> }
    if (raw.v === 2) return { v: 2, branches, told }
    // The first book held each red per system ("ubuntu tests/a.test.ts > works").
    const byKey: Record<string, Told> = {}
    for (const [id, one] of Object.entries(told)) {
      const key = id.slice(id.indexOf(' ') + 1)
      if (byKey[key]?.card == null) byKey[key] = one
    }
    return { v: 2, branches, told: byKey }
  } catch {
    return emptyCiBook()
  }
}

interface Commit {
  readonly sha: string
  readonly subject: string
  readonly at: number
}

/** The commits between two, people's own: no merges, none of Ship's. Newest last; null when they cannot be told. */
function commitsBetween(repo: string, from: string, to: string, api: CiTellDeps['api']): Commit[] | null {
  if (from === to) return []
  const raw = JSON.parse(api(`repos/${repo}/compare/${from}...${to}`)) as { total_commits: number; commits: { sha: string; parents: unknown[]; commit: { message: string; author: { name: string }; committer: { date: string } } }[] }
  const own = raw.commits.filter((c) => c.parents.length === 1 && c.commit.author.name !== 'github-actions[bot]')
  if (raw.total_commits > raw.commits.length || own.length > COMMITS_MOST) return null
  return own.map((c) => ({ sha: c.sha, subject: c.commit.message.split('\n')[0], at: Date.parse(c.commit.committer.date) }))
}

/** The repository's files a test file imports, without their endings. */
export function importsOf(file: string, text: string): string[] {
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])).replace(/\.[cm]?[jt]sx?$/, ''))
}

/** Does a commit that changed these files bear on this red? */
export function bears(red: Pick<StandingRed, 'platform' | 'file'>, imports: readonly string[], files: readonly string[]): boolean {
  if (red.file === null) return red.platform === 'native' || red.platform === 'race' ? files.some((f) => f.startsWith('native/')) : true
  const bare = (f: string): string => f.replace(/\.[cm]?[jt]sx?$/, '').replace(/\.d$/, '')
  return files.some((f) => f === red.file || imports.includes(bare(f)) || imports.includes(bare(f).replace(/\/index$/, '')))
}

/** Papers: a commit of nothing else turns no test red. */
const paper = (file: string): boolean => /\.md$/.test(file) || file.startsWith('docs/')

export const redWords = (red: Pick<StandingRed, 'platform' | 'key'>): string => `${red.key} (${red.platform})`

/** `near`: the commits named bear on the reds; else they are only what was pushed in between. */
export function tellText(branch: string, reds: readonly StandingRed[], commits: readonly Commit[], times: number, near: boolean): string {
  const [first] = reds
  const what = reds.length === 1 ? 'a test' : `${reds.length} tests`
  return [
    times > 1
      ? `Cookrew's CI watch: ${what} still red on ${branch}, after your last push that touches it.`
      : near
        ? `Cookrew's CI watch: ${what} went red on ${branch} with your push, which touches it or what it uses.`
        : `Cookrew's CI watch: ${what} went red on ${branch} with your push. Nothing in it touches the test directly: it may be flaky.`,
    ...reds.slice(0, 8).map((r) => `- ${redWords(r)}`),
    ...(reds.length > 8 ? [`- and ${reds.length - 8} more`] : []),
    `The run: ${first.failing.url}`,
    ...(first.after === null ? [] : [`${times > 1 ? '' : `${first.seen === 'new' ? 'Green in the run before, at' : 'Last run, and green, at'} ${first.after.sha.slice(0, 9)}. `}Your commits since: ${commits.slice(-5).map((c) => `${c.sha.slice(0, 9)} ${c.subject}`).join('; ')}`]),
    'Nothing is held by it. If your change broke it, fix it and push. If it did not (a flaky test, an outage), say which in one line and stop: you are told again only if you push something that touches it and it is still red.'
  ].join('\n')
}

/** What is read: each branch's CI, the lead first, and with main the nightly race run, which has no other reader. */
const watched = (branches: readonly string[]): { name: string; branch: string; of?: { workflow: string; event: string } }[] => [
  ...[...branches].sort((a, b) => Number(b === LEAD) - Number(a === LEAD)).map((branch) => ({ name: branch, branch })),
  ...(branches.includes('main') ? [{ name: 'the nightly race run', branch: 'main', of: { workflow: 'native-race.yml', event: 'schedule' } }] : [])
]

/** One look at every branch: the book after it. Tells at most one message per agent and branch. */
export async function ciTellPass(repo: string, branches: readonly string[], book: CiTellBook, deps: CiTellDeps): Promise<CiTellBook> {
  let next: { v: 2; branches: Record<string, RedBook>; told: Record<string, Told> } = { v: 2, branches: { ...book.branches }, told: { ...book.told } }
  const hub = reader(repo, deps)
  for (const { name, branch: ref, of } of watched(branches)) {
    try {
      const had = next.branches[name]
      const runs = finishedRuns(repo, ref, LOOK_BACK, had?.last ?? 0, deps.api, of).slice(had === undefined ? -FIRST_LOOK : 0)
      let at: RedBook = had ?? emptyBook()
      for (const run of runs) {
        const seen = fetchRun(repo, run, deps.api)
        at = [...seen.platforms.values()].some((p) => p.judged > 0) ? foldRun(at, seen).book : { ...at, last: run.id }
      }
      next.branches[name] = at
      const standing = Object.values(at.red)
      if (had === undefined) {
        // The first look learns what is red already.
        for (const red of standing) next.told[red.key] ??= silent(red)
        deps.say(`[ci] ${name}: ${standing.length} red to begin with`)
      } else await tellBranch(name, standing, next, hub, deps)
      // Green everywhere: forgotten, so that it is told when it comes back.
      const red = new Set(Object.values(next.branches).flatMap((b) => Object.values(b.red).map((r) => r.key)))
      next = { ...next, told: Object.fromEntries(Object.entries(next.told).filter(([key]) => red.has(key))) }
      deps.save(next)
    } catch (error) {
      deps.say(`[ci] ${name}: could not be read (${(error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 200)}): next sweep`)
    }
  }
  return next
}

/** Known, and told to nobody. */
const silent = (red: StandingRed): Told => ({ card: null, times: TELLS_MOST, run: red.failing.run, sha: red.failing.sha })

/** GitHub's commits as this pass asks after them, each read once. */
function reader(repo: string, deps: CiTellDeps) {
  const owners = new Map<string, string | null>()
  const files = new Map<string, { filename: string; patch?: string }[]>()
  const who = (commit: Commit): string | null => {
    if (!owners.has(commit.sha)) owners.set(commit.sha, deps.who(commit.subject, commit.at))
    return owners.get(commit.sha) ?? null
  }
  const filesOf = (sha: string): { filename: string; patch?: string }[] => {
    if (!files.has(sha)) files.set(sha, (JSON.parse(deps.api(`repos/${repo}/commits/${sha}`)) as { files?: { filename: string; patch?: string }[] }).files ?? [])
    return files.get(sha) ?? []
  }
  /** Does the commit add (`+`), or add or take away, a line with one of these names? */
  const names = (sha: string, wanted: readonly string[], signs = '+-'): boolean => {
    const lines = filesOf(sha).flatMap((f) => (f.patch ?? '').split('\n').filter((line) => signs.includes(line[0] || ' ')))
    return wanted.some((name) => lines.some((line) => new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`).test(line)))
  }
  const textOf = (file: string, sha: string): string => {
    try {
      return Buffer.from((JSON.parse(deps.api(`repos/${repo}/contents/${file}?ref=${sha}`)) as { content: string }).content, 'base64').toString('utf8')
    } catch {
      return ''
    }
  }
  /** Of these commits, the ones that bear on the red. */
  const bearing = (red: StandingRed, commits: readonly Commit[]): Commit[] => {
    if (commits.length === 0) return []
    const imports = red.unit !== 'typecheck' && red.file !== null && /\.[cm]?tsx?$/.test(red.file) ? importsOf(red.file, textOf(red.file, red.failing.sha)) : []
    const near = commits.filter((c) => bears(red, imports, filesOf(c.sha).map((f) => f.filename)) || (red.names !== undefined && names(c.sha, red.names)))
    // A type error quotes what it is about: of several, the commit that brought that name.
    const brought = near.length > 1 && red.names ? near.filter((c) => names(c.sha, red.names ?? [], '+')) : []
    return brought.length > 0 ? brought : near
  }
  return {
    who,
    bearing,
    between: (from: string, to: string): Commit[] | null => commitsBetween(repo, from, to, deps.api),
    papers: (commit: Commit): boolean => filesOf(commit.sha).every((f) => paper(f.filename))
  }
}

/** Has dev, in a run made after this red's, had it green? A type error is one on every system; a test only on its own. */
function mendedOnLead(red: StandingRed, lead: RedBook | undefined): boolean {
  if (lead === undefined || Object.values(lead.red).some((r) => r.key === red.key)) return false
  const same = red.unit === 'typecheck' ? (id: string) => id.endsWith(' typecheck') : (id: string) => id === `${red.platform} ${red.unit}` || id === `${red.platform} *`
  return Object.entries(lead.green).some(([id, at]) => same(id) && at.run > red.failing.run)
}

async function tellBranch(branch: string, standing: readonly StandingRed[], book: { branches: Record<string, RedBook>; told: Record<string, Told> }, hub: ReturnType<typeof reader>, deps: CiTellDeps): Promise<void> {
  const { told } = book
  const post = new Map<string, { reds: StandingRed[]; commits: Commit[]; times: number; near: boolean }>()
  const nobody: StandingRed[] = []
  const add = (card: string, red: StandingRed, commits: readonly Commit[], times: number, near: boolean): void => {
    const id = `${card} ${near}`
    const one = post.get(id) ?? { reds: [], commits: [], times, near }
    one.reds.push(red)
    one.commits.push(...commits.filter((c) => hub.who(c) === card && !one.commits.some((had) => had.sha === c.sha)))
    one.times = Math.max(one.times, times)
    post.set(id, one)
  }
  const seen = new Set<string>()
  for (const red of standing) {
    if (seen.has(red.key)) continue // the same test on another system
    seen.add(red.key)
    const before = told[red.key]
    if (before !== undefined && (before.card === null || before.times >= TELLS_MOST || red.failing.run <= before.run)) continue
    if (branch !== LEAD && mendedOnLead(red, book.branches[LEAD])) {
      told[red.key] = silent(red)
      deps.say(`[ci] ${branch}: ${redWords(red)} is fixed on ${LEAD}`)
      continue
    }
    if (before !== undefined && before.card !== null) {
      const { card } = before
      const since = hub.bearing(red, (hub.between(before.sha, red.failing.sha) ?? []).filter((c) => hub.who(c) === card))
      if (since.length > 0 && !mending(red)) add(card, red, since, before.times + 1, true)
      continue
    }
    if (deps.now() - Date.parse(red.at) > OLD_MS) {
      told[red.key] = silent(red)
      continue
    }
    if (mending(red)) {
      deps.say(`[ci] ${branch}: ${redWords(red)} waits for the run of a later commit that touches it`)
      continue
    }
    const commits = red.after === null ? null : hub.between(red.after.sha, red.sha)
    const near = hub.bearing(red, commits ?? [])
    const likely = near.length > 0 ? near : (commits ?? []).filter((c) => !hub.papers(c))
    const cards = new Set(likely.map(hub.who))
    const [card] = cards
    if (cards.size === 1 && card) add(card, red, likely, 1, near.length > 0)
    else nobody.push(red)
  }
  for (const [id, { reds, commits, times, near }] of post) {
    const card = id.split(' ')[0]
    const sent = await deps.tell(card, `ci:${branch}:${Math.max(...reds.map((r) => r.failing.run))}${near ? '' : ':far'}`, tellText(branch, reds, commits, times, near))
    deps.say(`[ci] ${branch}: ${sent ? 'told' : 'could not tell'} ${card.slice(0, 8)} of ${reds.map(redWords).join(', ')}`)
    // Not posted (the app is away): not marked, so the next sweep tries again.
    if (!sent) continue
    for (const red of reds) told[red.key] = { card, times, run: red.failing.run, sha: red.failing.sha }
    deps.save({ v: 2, ...book })
  }
  if (nobody.length > 0) {
    const shown = await deps.note(`CI: ${nobody.length === 1 ? redWords(nobody[0]) : `${nobody.length} tests`} went red on ${branch}; whose change it is cannot be told`)
    deps.say(`[ci] ${branch}: no one agent for ${nobody.map(redWords).join(', ')}${shown ? '' : ' (and no note could be shown: next sweep)'}`)
    if (shown) for (const red of nobody) told[red.key] = silent(red)
  }

  /** A commit on dev after the failing one that bears on it: its own run says whether the red is still one. */
  function mending(red: StandingRed): boolean {
    if (red.file === null || deps.now() - Date.parse(red.at) > HOLD_MS) return false
    return hub.bearing(red, hub.between(red.failing.sha, LEAD) ?? []).length > 0
  }
}
