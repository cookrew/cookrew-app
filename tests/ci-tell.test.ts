// A NEW RED GOES BACK TO ONE AGENT, ONCE; NOBODY IS GUESSED.
import { describe, expect, it } from 'vitest'
import { bears, ciTellPass, emptyCiBook, importsOf, readCiBook, type CiTellBook, type CiTellDeps } from '../registry/src/ci-tell'
import { cardsBySession, commitsWith, sessionOf } from '../registry/src/ci-pushers'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const NOW = Date.parse('2026-12-25T00:00:00Z')

/** A repository on GitHub, as far as the pass reads it: linear commits, dev runs of one test file. */
class Hub {
  commits: { sha: string; subject: string; files: string[]; bot?: boolean; merge?: boolean; patch?: string }[] = [{ sha: 'c0', subject: 'start', files: [] }]
  runs: { id: number; sha: string; red: boolean; at: string; branch: string; job: string }[] = []
  /** What a red run's log says. */
  redLog = ' ❯ tests/a.test.ts (2 tests | 1 failed) 1ms\n FAIL  tests/a.test.ts > works'
  source = "import { x } from '../src/main/store'"
  told: { card: string; key: string; text: string }[] = []
  notes: string[] = []
  nights: unknown[] = []
  tellWorks = true
  noteWorks = true
  /** Branches GitHub does not answer for. */
  down: string[] = []
  /** The book as it was last saved: what the next sweep starts from. */
  owners: Record<string, string | null> = {}
  book: CiTellBook = emptyCiBook()

  push(subject: string, owner: string | null, files = ['src/main/store.ts'], extra: { bot?: boolean; merge?: boolean; patch?: string } = {}): string {
    const sha = `c${this.commits.length}`
    this.commits.push({ sha, subject, files, ...extra })
    this.owners[subject] = owner
    return sha
  }
  run(red: boolean, at = '2026-12-24T23:50:00Z', { branch = 'dev', job = 'related', sha = this.commits.at(-1)!.sha } = {}): void {
    this.runs.push({ id: this.runs.length + 1, sha, red, at, branch, job })
  }
  api = (where: string): string => {
    const compare = /compare\/(c\d+)\.\.\.(c\d+|dev)$/.exec(where)
    if (compare) {
      const index = (sha: string): number => sha === 'dev' ? this.commits.length - 1 : this.commits.findIndex((c) => c.sha === sha)
      const between = this.commits.slice(index(compare[1]) + 1, index(compare[2]) + 1)
      return JSON.stringify({ total_commits: between.length, commits: between.map((c) => ({ sha: c.sha, parents: c.merge ? [1, 2] : [1], commit: { message: c.subject, author: { name: c.bot ? 'github-actions[bot]' : 'dev' }, committer: { date: '2026-12-24T23:40:00Z' } } })) })
    }
    const commit = /commits\/(c\d+)$/.exec(where)
    if (commit) return JSON.stringify({ files: this.commits.find((c) => c.sha === commit[1])!.files.map((filename) => ({ filename, patch: this.commits.find((c) => c.sha === commit[1])!.patch })) })
    if (where.includes('/contents/')) return JSON.stringify({ content: Buffer.from(this.source).toString('base64') })
    const jobs = /runs\/(\d+)\/jobs/.exec(where)
    if (jobs) return JSON.stringify({ jobs: [{ id: Number(jobs[1]), name: this.runs[Number(jobs[1]) - 1].job, conclusion: this.runs[Number(jobs[1]) - 1].red ? 'failure' : 'success', steps: [{ name: 'Run npm run typecheck', conclusion: this.runs[Number(jobs[1]) - 1].red && this.redLog.includes('error TS') ? 'failure' : 'success' }, { name: 'The tests', conclusion: this.runs[Number(jobs[1]) - 1].red ? 'failure' : 'success' }] }] })
    const logs = /jobs\/(\d+)\/logs/.exec(where)
    if (logs) return this.runs[Number(logs[1]) - 1].red ? this.redLog : ' ✓ tests/a.test.ts (2 tests) 1ms'
    if (where.includes('native-race.yml')) return JSON.stringify({ workflow_runs: this.nights })
    const branch = /branch=([^&]+)/.exec(where)![1]
    if (this.down.includes(branch)) throw new Error('connection reset')
    return JSON.stringify({ workflow_runs: this.runs.filter((r) => r.branch === branch).map((r) => ({ id: r.id, head_sha: r.sha, created_at: r.at, html_url: `https://ci/${r.id}`, status: 'completed', conclusion: r.red ? 'failure' : 'success' })) })
  }
  async sweep(branches = ['dev']): Promise<void> {
    const deps: CiTellDeps = {
      api: this.api,
      who: (subject) => this.owners[subject] ?? null,
      tell: async (card, key, text) => {
        if (this.tellWorks) this.told.push({ card, key, text })
        return this.tellWorks
      },
      note: async (text) => {
        if (this.noteWorks) this.notes.push(text)
        return this.noteWorks
      },
      save: (book) => void (this.book = JSON.parse(JSON.stringify(book)) as CiTellBook),
      now: () => NOW,
      say: () => undefined
    }
    await ciTellPass('o/r', branches, this.book, deps)
  }
}
const started = async (): Promise<Hub> => {
  const hub = new Hub()
  hub.run(false)
  await hub.sweep()
  return hub
}

describe('ciTellPass', () => {
  it('tells the agent whose commit it came with, once, with the test, the run and its commits', async () => {
    const hub = await started()
    hub.push('fix: store', 'card-a')
    hub.run(true)
    await hub.sweep()
    await hub.sweep()
    expect(hub.told).toHaveLength(1)
    expect(hub.told[0].card).toBe('card-a')
    expect(hub.told[0].text).toContain('tests/a.test.ts > works (ubuntu)')
    expect(hub.told[0].text).toContain('https://ci/2')
    expect(hub.told[0].text).toContain('c1 fix: store')
    expect(hub.notes).toEqual([])
  })

  it('tells nobody of what was red when it first looked', async () => {
    const hub = new Hub()
    hub.run(true)
    await hub.sweep()
    hub.push('fix: other', 'card-a')
    hub.run(true)
    await hub.sweep()
    expect([hub.told, hub.notes]).toEqual([[], []])
  })

  it('of several commits, the ones that touch the test or what it imports', async () => {
    const hub = await started()
    hub.push('fix: store', 'card-a', ['src/main/store.ts'])
    hub.push('docs: words', 'card-b', ['README.md'])
    hub.push('chore: 0.8.1', null, ['package.json'], { bot: true })
    hub.run(true)
    await hub.sweep()
    expect(hub.told.map((t) => t.card)).toEqual(['card-a'])
    expect(hub.told[0].text).not.toContain('docs: words')
  })

  // 12-25: two agents had touched src/main/index.ts; the error named what one of them had added.
  it('of two that touch the file of a type error, the one that added the name it quotes', async () => {
    const hub = await started()
    hub.redLog = "##[error]src/main/index.ts(10371,5): error TS2353: Object literal may only specify known properties, and 'gitGlance' does not exist in type 'SocketServerDeps'."
    hub.push('perf: chips', 'card-a', ['src/main/index.ts'], { patch: '@@ -1 +1 @@\n+    gitGlance: () => null,' })
    hub.push('fix: board', 'card-b', ['src/main/index.ts'], { patch: '@@ -9 +9 @@\n+    // not gitGlances\n-  gitGlance' })
    hub.run(true)
    await hub.sweep()
    expect(hub.told.map((t) => t.card)).toEqual(['card-a'])
  })

  it('guesses nobody when two agents could be, or one is unknown: the person gets one note', async () => {
    for (const other of ['card-b', null]) {
      const hub = await started()
      hub.push('fix: store', 'card-a')
      hub.push('fix: store again', other)
      hub.run(true)
      await hub.sweep()
      await hub.sweep()
      expect(hub.told).toEqual([])
      expect(hub.notes).toHaveLength(1)
    }
  })

  it('says it again only when that agent pushed since, and three times at most', async () => {
    const hub = await started()
    hub.push('fix: store', 'card-a')
    hub.run(true)
    await hub.sweep()
    hub.push('fix: elsewhere', 'card-b') // "not mine", and somebody else pushes
    hub.run(true)
    await hub.sweep()
    expect(hub.told).toHaveLength(1)
    for (let i = 0; i < 4; i += 1) {
      hub.push(`fix: try ${i}`, 'card-a')
      hub.run(true)
      await hub.sweep()
    }
    expect(hub.told.map((t) => t.card)).toEqual(['card-a', 'card-a', 'card-a'])
    expect(hub.told[1].text).toContain('still red on dev, after your last push that touches it')
  })

  it('leaves a red older than a day alone, and one that went green is told when it is back', async () => {
    const hub = await started()
    hub.push('fix: store', 'card-a')
    hub.run(true, '2026-12-22T00:00:00Z')
    await hub.sweep()
    expect([hub.told, hub.notes]).toEqual([[], []])
    hub.run(false)
    await hub.sweep()
    hub.push('fix: store 2', 'card-a')
    hub.run(true)
    await hub.sweep()
    expect(hub.told).toHaveLength(1)
  })

  // 12-25: dev's type error was told to its author, and again when the next release took it to main.
  it('one red is told once, whichever branch and system shows it next', async () => {
    const hub = await started()
    hub.run(false, undefined, { branch: 'main', job: 'check (windows-2022, 2/3)' })
    await hub.sweep(['main', 'dev'])
    hub.redLog = "##[error]src/main/index.ts(10371,5): error TS2353: 'gitGlance' does not exist in type 'SocketServerDeps'."
    hub.push('perf: chips', 'card-a', ['src/main/index.ts'], { patch: '+gitGlance' })
    hub.run(true)
    await hub.sweep(['main', 'dev'])
    hub.run(true, undefined, { branch: 'main', job: 'check (windows-2022, 2/3)' })
    await hub.sweep(['main', 'dev'])
    expect(hub.told).toHaveLength(1)
    expect(hub.told[0].text).toContain('went red on dev')
  })

  it('a red on main that dev has since shown fixed is told to nobody', async () => {
    const hub = await started()
    hub.run(false, undefined, { branch: 'main', job: 'check (ubuntu-latest, 1/3)' })
    await hub.sweep(['dev', 'main'])
    const broken = hub.push('fix: store', 'card-a')
    hub.run(true, undefined, { branch: 'main', job: 'check (ubuntu-latest, 1/3)', sha: broken })
    hub.push('fix: store, mended', 'card-b', ['src/main/deep.ts'])
    hub.run(false)
    await hub.sweep(['dev', 'main'])
    expect([hub.told, hub.notes]).toEqual([[], []])
    // dev runs the web suite on Ubuntu alone: a red of Windows' own is not shown fixed by it.
    const other = await started()
    other.run(false, undefined, { branch: 'main', job: 'check (windows-2022, 1/3)' })
    await other.sweep(['dev', 'main'])
    const sha = other.push('fix: store', 'card-a')
    other.run(true, undefined, { branch: 'main', job: 'check (windows-2022, 1/3)', sha })
    other.run(false)
    await other.sweep(['dev', 'main'])
    expect(other.told).toHaveLength(1)
  })

  it('waits for the run of a commit that may have mended it, an hour at most', async () => {
    const hub = await started()
    const broken = hub.push('fix: store', 'card-a')
    hub.run(true, undefined, { sha: broken })
    hub.push('fix: store, mended', 'card-a')
    await hub.sweep()
    expect(hub.told).toEqual([])
    hub.run(false)
    await hub.sweep()
    expect(hub.told).toEqual([])
    const late = await started()
    const old = late.push('fix: store', 'card-a')
    late.run(true, '2026-12-24T22:30:00Z', { sha: old })
    late.push('fix: store, mended?', 'card-a')
    await late.sweep()
    expect(late.told).toHaveLength(1)
  })

  it('says nothing twice when a later branch cannot be read', async () => {
    const hub = await started()
    hub.run(false, undefined, { branch: 'main', job: 'check (ubuntu-latest, 1/3)' })
    await hub.sweep(['dev', 'main'])
    hub.push('fix: store', 'card-a')
    hub.run(true)
    hub.down = ['main']
    for (let i = 0; i < 5; i += 1) await hub.sweep(['dev', 'main'])
    expect(hub.told).toHaveLength(1)
  })

  it('says so when nothing pushed touches the test, and blames no paper', async () => {
    const hub = await started()
    hub.push('feat: fleet', 'card-a', ['src/main/fleet.ts'])
    hub.run(true)
    await hub.sweep()
    expect(hub.told[0].text).toContain('Nothing in it touches the test directly: it may be flaky')
    expect(hub.told[0].text).not.toContain('likely yours')
    const words = await started()
    words.push('docs: words', 'card-a', ['README.md'])
    words.run(true)
    await words.sweep()
    expect(words.told).toEqual([])
  })

  it('"not mine" ends it: other work by that agent brings no second message', async () => {
    const hub = await started()
    hub.push('fix: store', 'card-a')
    hub.run(true)
    await hub.sweep()
    for (const file of ['README.md', 'src/main/fleet.ts', 'native/app/board.go']) {
      hub.push(`feat: ${file}`, 'card-a', [file])
      hub.run(true)
      await hub.sweep()
    }
    expect(hub.told).toHaveLength(1)
  })

  it('a note that could not be shown is tried again', async () => {
    const hub = await started()
    hub.push('fix: store', null)
    hub.run(true)
    hub.noteWorks = false
    await hub.sweep()
    hub.noteWorks = true
    await hub.sweep()
    await hub.sweep()
    expect(hub.notes).toHaveLength(1)
  })

  it('reads the nightly race run with main', async () => {
    const hub = await started()
    const seen: string[] = []
    const api = hub.api
    hub.api = (where) => {
      seen.push(where)
      return api(where)
    }
    await hub.sweep(['main'])
    expect(seen.some((where) => where.includes('workflows/native-race.yml/runs?branch=main&event=schedule'))).toBe(true)
    expect(Object.keys(hub.book.branches)).toContain('the nightly race run')
  })

  it('tries again at the next sweep while the app is away', async () => {
    const hub = await started()
    hub.push('fix: store', 'card-a')
    hub.run(true)
    hub.tellWorks = false
    await hub.sweep()
    hub.tellWorks = true
    await hub.sweep()
    expect(hub.told).toHaveLength(1)
  })
})

it('reads the first book, which held a red per system, without telling it again', () => {
  const old = { branches: {}, told: { 'ubuntu tests/a.test.ts > works': { card: 'card-a', times: 1, run: 7, sha: 'x' }, 'windows tests/a.test.ts > works': { card: null, times: 3, run: 8, sha: 'y' } } }
  expect(readCiBook(JSON.stringify(old)).told).toEqual({ 'tests/a.test.ts > works': { card: 'card-a', times: 1, run: 7, sha: 'x' } })
  expect(readCiBook('{')).toEqual(emptyCiBook())
})

it('reads a test file’s imports, and which commits bear on it', () => {
  const imports = importsOf('tests/a.test.ts', "import { x } from '../src/main/store'\nconst y = await import('../note-site/kit.mjs')\nimport z from 'vitest'")
  expect(imports).toEqual(['src/main/store', 'note-site/kit'])
  const red = { platform: 'ubuntu', file: 'tests/a.test.ts' }
  expect(bears(red, imports, ['note-site/kit.mjs'])).toBe(true)
  expect(bears(red, imports, ['src/main/store/index.ts'])).toBe(true)
  expect(bears(red, imports, ['README.md'])).toBe(false)
  expect(bears({ platform: 'native', file: null }, [], ['native/app/board.go'])).toBe(true)
  expect(bears({ platform: 'native', file: null }, [], ['src/main/store.ts'])).toBe(false)
})

describe('whose commit it is', () => {
  const call = (command: string): string => JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } })
  const answer = (text: string): string => JSON.stringify({ message: { content: [{ type: 'tool_result', content: text }] } })

  it('is the session that typed git commit with the subject, not one that only read it', () => {
    const files: Record<string, string> = {
      a: [call('ls'), call('git add x && git commit -q -m "fix(cli): a \\"quoted\\" word"')].join('\n'),
      b: [call('git log -3'), answer('abc fix(cli): a "quoted" word')].join('\n')
    }
    expect(commitsWith(Buffer.from(files.a), 'fix(cli): a \\"quoted\\" word')).toEqual({ committed: true, pushed: false })
    const read = (file: string): Buffer => Buffer.from(files[file])
    expect(sessionOf('fix(cli): a \\"quoted\\" word', [{ session: 'a', file: 'a' }, { session: 'b', file: 'b' }], read)).toBe('a')
    expect(sessionOf('fix: nobody’s', [{ session: 'a', file: 'a' }], read)).toBeNull()
  })

  it('a transcript that cannot be read costs itself, not the others', () => {
    const read = (file: string): Buffer => {
      if (file === 'huge') throw new RangeError('File size is greater than 2 GiB')
      return Buffer.from(call('git commit -m "fix: x"'))
    }
    expect(sessionOf('fix: x', [{ session: 'huge', file: 'huge' }, { session: 'a', file: 'a' }], read)).toBe('a')
  })

  it('of two, the one that pushed it; else nobody', () => {
    const one = call('git commit -m "fix: x"')
    const two = call('git commit -m "fix: x" && git push origin HEAD:dev')
    const at = (texts: string[]): string | null => sessionOf('fix: x', texts.map((_, i) => ({ session: String(i), file: String(i) })), (file) => Buffer.from(texts[Number(file)]))
    expect(at([one, two])).toBe('1')
    expect(at([one, one])).toBeNull()
  })

  it('finds the card by its session, or by one it had before', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ci-cards-'))
    try {
      mkdirSync(path.join(dir, 'w1'))
      mkdirSync(path.join(dir, 'empty'))
      writeFileSync(path.join(dir, 'w1', 'workspace.json'), JSON.stringify({ nodes: [{ kind: 'terminal', id: 'card-a', claudeSessionId: 's2', sessionLineage: ['s1'] }, { kind: 'note', id: 'n' }] }))
      expect([...cardsBySession(dir)]).toEqual([['s1', 'card-a'], ['s2', 'card-a']])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
