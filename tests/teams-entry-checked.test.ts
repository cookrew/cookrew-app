// A start brings the saved teams onto the entry-agent field, and read every snapshot whole to find
// the ones that need it: 71 ms of a 646 ms start for 22 teams of 16 MB (2026-12-26), a snapshot
// holding its agents' conversations. One that was read and needed nothing is not read again while
// its file is the one that was read (teams-checked.ts). The snapshots a start reads are counted here.
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TeamStore } from '../src/main/teams'
import { TEAMS_CHECKED_FILE, TEAMS_CHECKED_VERSION, checkedText, parseChecked } from '../src/main/teams-checked'

/** Every file the code under test read whole. */
const disk = vi.hoisted(() => ({ read: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: ((...args: unknown[]) => {
      disk.read.push(String(args[0]))
      return (actual.readFileSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.readFileSync
  }
})

type Node = { kind: string; id: string; name: string; orch?: boolean }
const agent = (id: string, orch = false): Node => ({ kind: 'terminal', id, name: `Agent ${id}`, orch })
const note = (id: string): Node => ({ kind: 'note', id, name: `Note ${id}` })

interface Snapshot {
  name: string
  savedAt: number
  nodes: Node[]
  connections: never[]
  turns: Record<string, unknown>
  entryAgent?: string
}

const snapshot = (name: string, nodes: Node[], entryAgent?: string): Snapshot => ({
  name,
  savedAt: 1,
  nodes,
  connections: [],
  turns: {},
  ...(entryAgent === undefined ? {} : { entryAgent })
})

/** The kinds of snapshot a directory holds: in order, saved before the field, saved before leaders, with no agent. */
const KINDS = {
  inOrder: (name: string) => snapshot(name, [agent('a'), agent('b', true)], 'Agent b'),
  beforeTheField: (name: string) => snapshot(name, [agent('a'), agent('b', true)]),
  leaderless: (name: string) => snapshot(name, [agent('a'), agent('b')], 'Agent b'),
  notesOnly: (name: string) => snapshot(name, [note('n')])
} as const
type Kind = keyof typeof KINDS

/** What a start leaves of a snapshot, by the rule itself: its entry agent stamped, and made the leader where there was none. */
function broughtIntoOrder(before: Snapshot): Snapshot {
  const agents = before.nodes.filter((n) => n.kind === 'terminal')
  const leaderless = agents.length > 0 && !agents.some((n) => n.orch === true)
  if (before.entryAgent && !leaderless) return before
  if (agents.length === 0) return before
  const named = before.entryAgent ? agents.find((n) => n.name === before.entryAgent) : undefined
  const entry = named ?? agents.find((n) => n.orch) ?? agents[0]
  const nodes = leaderless ? before.nodes.map((n) => (n.kind === 'terminal' ? { ...n, orch: n.id === entry.id } : n)) : before.nodes
  return { ...before, nodes, entryAgent: entry.name }
}

interface World {
  dir: string
  kept: string
  file: (name: string) => string
  put: (name: string, kind: Kind) => void
  /** One start: a store with nothing in memory. How many it brought into order, and the snapshots it read. */
  start: () => { migrated: number; read: string[] }
  now: (name: string) => Snapshot
}

function world(): World {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-teams-checked-'))
  const file = (name: string): string => path.join(dir, `${name}.json`)
  // Each write at its own time: a stamp is the file's length, time and inode, and two writes in
  // one tick of a coarse clock would be one file to it.
  let clock = 1_700_000_000
  const put = (name: string, kind: Kind): void => {
    writeFileSync(file(name), JSON.stringify(KINDS[kind](name)))
    clock += 10
    utimesSync(file(name), clock, clock)
  }
  return {
    dir,
    kept: path.join(dir, TEAMS_CHECKED_FILE),
    file,
    put,
    start: () => {
      disk.read.length = 0
      const migrated = new TeamStore(dir).migrateEntryAgents()
      return { migrated, read: disk.read.filter((read) => read.endsWith('.json')).map((read) => path.basename(read, '.json')).sort() }
    },
    now: (name) => JSON.parse(readFileSync(file(name), 'utf8')) as Snapshot
  }
}

describe('the saved teams a start has looked at', () => {
  it('a start reads every snapshot once; the next reads none that needed nothing', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.put('beta', 'inOrder')
    w.put('notes', 'notesOnly')
    expect(w.start()).toEqual({ migrated: 0, read: ['alpha', 'beta', 'notes'] })
    expect(w.start()).toEqual({ migrated: 0, read: [] })
    expect(w.start()).toEqual({ migrated: 0, read: [] })
  })

  it('one it brought into order is read once more, as the file it is now, and then no more', () => {
    const w = world()
    w.put('old', 'beforeTheField')
    w.put('headless', 'leaderless')
    w.put('fine', 'inOrder')
    expect(w.start()).toEqual({ migrated: 2, read: ['fine', 'headless', 'old'] })
    expect(w.now('old').entryAgent).toBe('Agent b')
    expect(w.now('headless').nodes.map((n) => n.orch)).toEqual([false, true])
    expect(w.start()).toEqual({ migrated: 0, read: ['headless', 'old'] })
    expect(w.start()).toEqual({ migrated: 0, read: [] })
  })

  it('a snapshot saved again is read again, and brought into order when it needs it', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.put('beta', 'inOrder')
    w.start()
    w.put('alpha', 'beforeTheField')
    expect(w.start()).toEqual({ migrated: 1, read: ['alpha'] })
    expect(w.now('alpha').entryAgent).toBe('Agent b')
  })

  it('one saved again and in order is read once: the stamp kept is the one of the file as it is now', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.put('beta', 'inOrder')
    w.start()
    w.put('alpha', 'inOrder')
    expect(w.start()).toEqual({ migrated: 0, read: ['alpha'] })
    expect(w.start()).toEqual({ migrated: 0, read: [] })
  })

  it('the same length at another time is another file: read again', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.start()
    const size = statSync(w.file('alpha')).size
    // 'Agent b' is the leader either way; only who is named differs, in as many bytes.
    writeFileSync(w.file('alpha'), readFileSync(w.file('alpha'), 'utf8').replace('"entryAgent":"Agent b"', '"entryAgent":"Agent a"'))
    expect(statSync(w.file('alpha')).size).toBe(size)
    utimesSync(w.file('alpha'), 1_800_000_000, 1_800_000_000)
    expect(w.start()).toEqual({ migrated: 0, read: ['alpha'] })
  })

  it('another file under the name, of the same length and time, is read', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.start()
    const stat = statSync(w.file('alpha'))
    const other = path.join(w.dir, 'incoming.tmp')
    // The same snapshot without its entry agent, filled out to the same length: one a start must bring into order.
    const without = readFileSync(w.file('alpha'), 'utf8').replace(',"entryAgent":"Agent b"', '')
    expect(without).not.toContain('entryAgent')
    writeFileSync(other, without.padEnd(stat.size, ' '))
    utimesSync(other, stat.atime, stat.mtime)
    renameSync(other, w.file('alpha'))
    const now = statSync(w.file('alpha'))
    expect([now.size, now.mtimeMs]).toEqual([stat.size, stat.mtimeMs])
    expect(now.ino).not.toBe(stat.ino)
    expect(w.start()).toEqual({ migrated: 1, read: ['alpha'] })
  })

  it('a file that is no snapshot is looked at by every start: only a snapshot that was read is kept', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    writeFileSync(w.file('torn'), '{"name":"torn","savedAt":1,"nodes":[')
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(w.start()).toEqual({ migrated: 0, read: ['alpha', 'torn'] })
      expect(w.start()).toEqual({ migrated: 0, read: ['torn'] })
    } finally {
      quiet.mockRestore()
    }
    expect([...parseChecked(readFileSync(w.kept, 'utf8')).keys()]).toEqual(['alpha.json'])
  })

  it('keeps a stamp for each file and nothing of a snapshot, beside them, where no listing takes it for a team', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.put('beta', 'inOrder')
    w.start()
    const text = readFileSync(w.kept, 'utf8')
    const stat = statSync(w.file('alpha'))
    expect(JSON.parse(text)).toEqual({
      v: TEAMS_CHECKED_VERSION,
      files: { 'alpha.json': `${stat.size}:${stat.mtimeMs}:${stat.ino}`, 'beta.json': expect.stringMatching(/^\d+:[\d.]+:\d+$/) }
    })
    expect(text).not.toContain('Agent')
    expect(path.dirname(w.kept)).toBe(w.dir)
    expect(TEAMS_CHECKED_FILE.endsWith('.json')).toBe(false)
    expect(new TeamStore(w.dir).list().map((team) => team.name).sort()).toEqual(['alpha', 'beta'])
    if (process.platform !== 'win32') expect(statSync(w.kept).mode & 0o777).toBe(0o600)
    expect(readdirSync(w.dir).sort()).toEqual([TEAMS_CHECKED_FILE, 'alpha.json', 'beta.json'])
  })

  it('writes it when it changed and not when it did not; a snapshot that is gone leaves it', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.put('beta', 'inOrder')
    w.start()
    const first = statSync(w.kept)
    w.start()
    expect(statSync(w.kept).ino).toBe(first.ino)
    rmSync(w.file('beta'))
    expect(w.start()).toEqual({ migrated: 0, read: [] })
    expect([...parseChecked(readFileSync(w.kept, 'utf8')).keys()]).toEqual(['alpha.json'])
  })

  it('without it, or with one of another kind, every snapshot is read once and it is kept again', () => {
    const w = world()
    w.put('alpha', 'inOrder')
    w.put('beta', 'inOrder')
    w.start()
    const kept = readFileSync(w.kept, 'utf8')
    for (const other of [null, '{torn', '[]', 'null', kept.replace(`"v":${TEAMS_CHECKED_VERSION}`, `"v":${TEAMS_CHECKED_VERSION + 1}`), '{"v":1,"files":["alpha.json"]}']) {
      if (other === null) rmSync(w.kept)
      else writeFileSync(w.kept, other)
      expect(w.start(), String(other)).toEqual({ migrated: 0, read: ['alpha', 'beta'] })
      expect(readFileSync(w.kept, 'utf8'), String(other)).toBe(kept)
      expect(w.start(), String(other)).toEqual({ migrated: 0, read: [] })
    }
  })

  it('a stamp that is not one is no stamp', () => {
    expect([...parseChecked('{"v":1,"files":{"a.json":"1:2:3","b.json":4,"c.json":""}}')]).toEqual([['a.json', '1:2:3']])
    expect(checkedText(new Map([['b.json', '2'], ['a.json', '1']]))).toBe('{"v":1,"files":{"a.json":"1","b.json":"2"}}\n')
  })

  it('no teams yet: nothing is read and nothing is made', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cookrew-teams-none-'))
    const dir = path.join(root, 'teams')
    expect(new TeamStore(dir).migrateEntryAgents()).toBe(0)
    expect(existsSync(dir)).toBe(false)
  })

  // Starts in a row over a directory that changes between them: after each, every snapshot is
  // what the rule makes of what it was. A start that skipped one it should have read leaves it wrong.
  it.each([1, 2, 3, 4, 5, 6])('leaves every snapshot as a start that keeps nothing would, run %i', (seed) => {
    let state = seed * 2654435761
    const random = (n: number): number => {
      state = (Math.imul(state ^ (state >>> 15), 2246822519) + 374761393) >>> 0
      return state % n
    }
    const kinds = Object.keys(KINDS) as Kind[]
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const w = world()
    let skipped = 0
    let read = 0
    for (let step = 0; step < 40; step += 1) {
      for (const name of names) {
        const dice = random(10)
        if (dice < 2) w.put(name, kinds[random(kinds.length)])
        else if (dice === 2) rmSync(w.file(name), { force: true })
      }
      if (random(8) === 0) rmSync(w.kept, { force: true })
      const present = names.filter((name) => existsSync(w.file(name)))
      const before = new Map(present.map((name) => [name, w.now(name)]))
      const started = w.start()
      read += started.read.length
      skipped += present.length - started.read.length
      for (const name of present) expect(w.now(name), `step ${step}, ${name}`).toEqual(broughtIntoOrder(before.get(name) as Snapshot))
      expect(started.migrated, `step ${step}`).toBe(present.filter((name) => JSON.stringify(broughtIntoOrder(before.get(name) as Snapshot)) !== JSON.stringify(before.get(name))).length)
    }
    // Both happened, or the run tested nothing.
    expect(skipped).toBeGreaterThan(40)
    expect(read).toBeGreaterThan(40)
  })
})
