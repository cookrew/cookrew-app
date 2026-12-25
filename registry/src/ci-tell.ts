import path from 'node:path'
import { emptyBook, fetchRun, finishedRuns, foldRun, type RedBook, type StandingRed } from '../../scripts/ci-new-red.mjs'

/**
 * A NEW RED GOES BACK TO THE AGENT WHOSE CHANGE IT CAME WITH. CI reports beside a
 * release and holds nothing, so somebody has to read the report. The crash bridge's
 * sweep (crash-issues-cli.ts) reads dev's and main's finished runs, asks
 * scripts/ci-new-red.mjs which reds are new, and tells one agent, once:
 *
 *   - whose: the commits between the last run that had the test green and this one;
 *     of those, the ones that touch the failing test or a file it imports, else, for
 *     a native test, native/; of several, the ones that add a name the type error
 *     quotes. When that leaves one agent on this Mac, it is told.
 *     When it does not, nobody is guessed: the person gets one desktop note;
 *   - again: only when that agent has pushed since and it is still red, three times
 *     in all. An agent that answers "not mine" and pushes nothing is left alone;
 *   - never about old news: a red older than a day when it is first read is noted
 *     and nobody is told, so a Mac that slept wakes no one.
 */

export const TELLS_MOST = 3
export const OLD_MS = 24 * 60 * 60 * 1000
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
  /** One line to the person, on the desktop. */
  readonly note: (text: string) => Promise<void>
  readonly now: () => number
  readonly say: (line: string) => void
}

interface Told {
  /** null: nobody was named. */
  readonly card: string | null
  readonly times: number
  /** The run it had failed in when last told, and that run's commit: only a push after it, seen red again, is news. */
  readonly run: number
  readonly sha: string
}
export interface CiTellBook {
  readonly branches: Readonly<Record<string, RedBook>>
  readonly told: Readonly<Record<string, Told>>
}
export const emptyCiBook = (): CiTellBook => ({ branches: {}, told: {} })

export function readCiBook(text: string): CiTellBook {
  try {
    const raw = JSON.parse(text) as Partial<CiTellBook>
    return raw && [raw.branches, raw.told].every((part) => typeof part === 'object' && part !== null) ? (raw as CiTellBook) : emptyCiBook()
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

export const redWords = (red: Pick<StandingRed, 'platform' | 'key'>): string => `${red.key} (${red.platform})`

export function tellText(branch: string, reds: readonly StandingRed[], commits: readonly Commit[], times: number): string {
  const [first] = reds
  return [
    `Cookrew's CI watch: ${reds.length === 1 ? 'a test' : `${reds.length} tests`} ${times > 1 ? 'still red' : 'went red'} on ${branch}${times > 1 ? ' after your last push' : ', and the change is likely yours'}.`,
    ...reds.slice(0, 8).map((r) => `- ${redWords(r)}`),
    ...(reds.length > 8 ? [`- and ${reds.length - 8} more`] : []),
    `The run: ${first.failing.url}`,
    ...(first.after === null ? [] : [`${times > 1 ? '' : `${first.seen === 'new' ? 'Green in the run before, at' : 'Last run, and green, at'} ${first.after.sha.slice(0, 9)}. `}Your commits since: ${commits.slice(-5).map((c) => `${c.sha.slice(0, 9)} ${c.subject}`).join('; ')}`]),
    'Nothing is held by it. If your change broke it, fix it and push. If it did not (a flaky test, an outage), say which in one line and stop: you are told again only if you push again and it is still red.'
  ].join('\n')
}

/** What is read: each branch's CI, and with main the nightly race run, which has no other reader. */
const watched = (branches: readonly string[]): { name: string; branch: string; of?: { workflow: string; event: string } }[] => [
  ...branches.map((branch) => ({ name: branch, branch })),
  ...(branches.includes('main') ? [{ name: 'the nightly race run', branch: 'main', of: { workflow: 'native-race.yml', event: 'schedule' } }] : [])
]

/** One look at every branch: the book after it. Tells at most one message per agent and branch. */
export async function ciTellPass(repo: string, branches: readonly string[], book: CiTellBook, deps: CiTellDeps): Promise<CiTellBook> {
  const next: { branches: Record<string, RedBook>; told: Record<string, Told> } = { branches: { ...book.branches }, told: { ...book.told } }
  for (const { name: branch, branch: ref, of } of watched(branches)) {
    const had = next.branches[branch]
    const runs = finishedRuns(repo, ref, LOOK_BACK, had?.last ?? 0, deps.api, of).slice(had === undefined ? -FIRST_LOOK : 0)
    let at: RedBook = had ?? emptyBook()
    for (const run of runs) {
      const seen = fetchRun(repo, run, deps.api)
      at = [...seen.platforms.values()].some((p) => p.judged > 0) ? foldRun(at, seen).book : { ...at, last: run.id }
    }
    next.branches[branch] = at
    const standing = Object.values(at.red)
    if (had === undefined) {
      // The first look learns what is red already.
      for (const red of standing) next.told[red.id] ??= silent(red)
      deps.say(`[ci] ${branch}: ${standing.length} red to begin with`)
      continue
    }
    await tellBranch(repo, branch, standing, next.told, deps)
  }
  // Green everywhere: forgotten, so that it is told when it comes back.
  const red = new Set(Object.values(next.branches).flatMap((b) => Object.keys(b.red)))
  next.told = Object.fromEntries(Object.entries(next.told).filter(([id]) => red.has(id)))
  return next
}

/** Known, and told to nobody. */
const silent = (red: StandingRed): Told => ({ card: null, times: TELLS_MOST, run: red.failing.run, sha: red.failing.sha })

async function tellBranch(repo: string, branch: string, standing: readonly StandingRed[], told: Record<string, Told>, deps: CiTellDeps): Promise<void> {
  const owners = new Map<string, string | null>()
  const who = (commit: Commit): string | null => {
    if (!owners.has(commit.sha)) owners.set(commit.sha, deps.who(commit.subject, commit.at))
    return owners.get(commit.sha) ?? null
  }
  const files = new Map<string, { filename: string; patch?: string }[]>()
  const filesOf = (sha: string): { filename: string; patch?: string }[] => {
    if (!files.has(sha)) files.set(sha, (JSON.parse(deps.api(`repos/${repo}/commits/${sha}`)) as { files?: { filename: string; patch?: string }[] }).files ?? [])
    return files.get(sha) ?? []
  }
  const adds = (sha: string, names: readonly string[]): boolean => {
    const added = filesOf(sha).flatMap((f) => (f.patch ?? '').split('\n').filter((line) => line.startsWith('+')))
    return names.some((name) => added.some((line) => new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`).test(line)))
  }
  const post = new Map<string, { reds: StandingRed[]; commits: Commit[]; times: number }>()
  const nobody: StandingRed[] = []
  for (const red of standing) {
    const before = told[red.id]
    if (before !== undefined) {
      if (before.card === null || before.times >= TELLS_MOST || red.failing.run <= before.run) continue
      const since = (commitsBetween(repo, before.sha, red.failing.sha, deps.api) ?? []).filter((c) => who(c) === before.card)
      if (since.length === 0) continue
      add(before.card, red, since, before.times + 1)
      continue
    }
    if (deps.now() - Date.parse(red.at) > OLD_MS) {
      told[red.id] = silent(red)
      continue
    }
    const commits = red.after === null ? null : commitsBetween(repo, red.after.sha, red.sha, deps.api)
    const imports = commits !== null && commits.length > 1 && red.file !== null && /\.[cm]?tsx?$/.test(red.file) ? importsOf(red.file, textOf(red.file, red.sha)) : []
    const near = commits === null || commits.length <= 1 ? (commits ?? []) : commits.filter((c) => bears(red, imports, filesOf(c.sha).map((f) => f.filename)))
    // The failing test's own file first; when no commit touches it, every commit between is as likely.
    let likely = near.length > 0 ? near : (commits ?? [])
    // A type error quotes what it is about: of several, the commit that brought that name.
    const quoting = likely.length > 1 && red.names ? likely.filter((c) => adds(c.sha, red.names ?? [])) : []
    if (quoting.length > 0) likely = quoting
    const cards = new Set(likely.map(who))
    const [card] = cards
    if (cards.size === 1 && card) add(card, red, likely, 1)
    else nobody.push(red)
  }
  for (const [card, { reds, commits, times }] of post) {
    const sent = await deps.tell(card, `ci:${branch}:${Math.max(...reds.map((r) => r.failing.run))}`, tellText(branch, reds, commits, times))
    deps.say(`[ci] ${branch}: ${sent ? 'told' : 'could not tell'} ${card.slice(0, 8)} of ${reds.map(redWords).join(', ')}`)
    // Not posted (the app is away): not marked, so the next sweep tries again.
    if (sent) for (const red of reds) told[red.id] = { card, times, run: red.failing.run, sha: red.failing.sha }
  }
  if (nobody.length > 0) {
    await deps.note(`CI: ${nobody.length === 1 ? redWords(nobody[0]) : `${nobody.length} tests`} went red on ${branch}; whose change it is cannot be told`)
    deps.say(`[ci] ${branch}: no one agent for ${nobody.map(redWords).join(', ')}`)
    for (const red of nobody) told[red.id] = silent(red)
  }

  function add(card: string, red: StandingRed, commits: Commit[], times: number): void {
    const one = post.get(card) ?? { reds: [], commits: [], times }
    one.reds.push(red)
    one.commits = [...one.commits, ...commits.filter((c) => who(c) === card && !one.commits.some((had) => had.sha === c.sha))]
    one.times = Math.max(one.times, times)
    post.set(card, one)
  }
  function textOf(file: string, sha: string): string {
    try {
      return Buffer.from((JSON.parse(deps.api(`repos/${repo}/contents/${file}?ref=${sha}`)) as { content: string }).content, 'base64').toString('utf8')
    } catch {
      return ''
    }
  }
}
