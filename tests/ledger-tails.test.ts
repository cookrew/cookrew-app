// A start read every agent's ledger whole, with its marks and its annotations, to
// draw one row an agent: 43 MB in 2,000 files, 0.43 s of the main thread in the
// loop's first turn (boot profile, 2026-12-26). A row reads the newest turns and
// a count, so those are kept between starts (ledger-tails.ts). What a start
// opens is counted here, by the file: the test that would have caught it.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boardSourcesFrom } from '../src/main/board-index'
import { buildFleet, type FleetInput } from '../src/main/fleet/build'
import { promptLine } from '../src/main/fleet/lines'
import {
  KEPT_TAILS_VERSION,
  LEDGER_TAIL_TURNS,
  keptTailsText,
  parseKeptTails,
  tailHolds,
  tailOf,
  type KeptTail,
  type LedgerTails,
  type NamesTask
} from '../src/main/ledger-tails'
import { noteLedgerWrite } from '../src/main/ledger-writes'
import { writeMark } from '../src/main/marks'
import { ScrapeHistoryStore } from '../src/main/scrape-history'
import { TurnStore, type TurnStoreOptions } from '../src/main/turn-store'
import { mergeBoard, type BoardAgentMeta } from '../src/shared/board'
import type { CanvasNode, WorkspaceState } from '../src/shared/model'
import { checkpointIdentity } from '../src/shared/session-turns'
import type { TurnRecord } from '../src/shared/turn'
import { terminal } from './fleet-fixture'

/** The files the code under test opened or read whole, and one to refuse. */
const disk = vi.hoisted(() => ({ opened: [] as string[], refuse: null as string | null }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const counted =
    <T extends (...args: never[]) => unknown>(real: T): T =>
    ((...args: unknown[]) => {
      const file = String(args[0])
      disk.opened.push(file)
      if (disk.refuse !== null && file === disk.refuse) throw new Error('refused by the test')
      return (real as unknown as (...a: unknown[]) => unknown)(...args)
    }) as unknown as T
  return { ...actual, openSync: counted(actual.openSync), readFileSync: counted(actual.readFileSync) }
})

afterEach(() => {
  disk.refuse = null
})

/** The fleet's own rule (index.ts wires the same): a prompt whose first real line is not harness noise. */
const namesTask: NamesTask = (record) => promptLine(record.prompt) !== ''

const NOISE = '<task-notification>\n<task-id>t1</task-id>\n</task-notification>'

const turn = (index: number, extra: Partial<TurnRecord> = {}): TurnRecord => ({
  index,
  prompt: `ask ${index}`,
  reply: `answer ${index}`,
  startedAt: index * 10,
  endedAt: index * 10 + 5,
  ...extra
})

/** `count` turns, the newest `noise` of them harness noise. */
const history = (count: number, noise = 0): TurnRecord[] =>
  Array.from({ length: count }, (_, i) => turn(i + 1, i >= count - noise ? { prompt: NOISE } : {}))

interface World {
  root: string
  dir: string
  tailsFile: string
  writer: ScrapeHistoryStore
  /** A store as a start makes one: nothing in memory, the kept tails beside the ledgers. */
  start: (extra?: TurnStoreOptions) => TurnStore
  /** A start, its answer, and the ledger, annotation and marks files it opened for it. */
  started: (extra?: TurnStoreOptions) => { store: TurnStore; tails: LedgerTails; opened: string[] }
}

function world(): World {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-tails-'))
  const dir = path.join(root, 'turns')
  const tailsFile = path.join(root, 'turn-tails.jsonl')
  const start = (extra: TurnStoreOptions = {}): TurnStore =>
    new TurnStore(dir, undefined, undefined, { tailsFile, namesTask, saveTailsMs: 60_000, ...extra })
  const first = start()
  return {
    root,
    dir,
    tailsFile,
    writer: new ScrapeHistoryStore(dir, first.annotationsDir),
    start,
    started: (extra) => {
      const store = start(extra)
      disk.opened = []
      const tails = store.loadAllTails()
      const opened = disk.opened.filter((file) => file !== tailsFile).map((file) => path.relative(root, file))
      return { store, tails, opened }
    }
  }
}

/** A run that read the ledgers and kept their tails, as a daemon does a moment after its start. */
async function keptBy(w: World, extra?: TurnStoreOptions): Promise<LedgerTails> {
  const store = w.start(extra)
  const tails = store.loadAllTails()
  await store.saveTails()
  return tails
}

const plain = (tails: LedgerTails): Record<string, { count: number | undefined; turns: readonly TurnRecord[] }> =>
  Object.fromEntries([...tails.turns].sort(([a], [b]) => a.localeCompare(b)).map(([id, turns]) => [id, { count: tails.counts.get(id), turns }]))

describe('a tail', () => {
  it('is the newest turns down to the newest whose prompt names a task', () => {
    expect(tailOf(history(10), namesTask).map((r) => r.index)).toEqual([10])
    expect(tailOf(history(10, 3), namesTask).map((r) => r.index)).toEqual([7, 8, 9, 10])
    expect(tailOf([], namesTask)).toEqual([])
  })

  it('is at most the turns a task line looks back, and all of a short ledger', () => {
    expect(tailOf(history(60, 60), namesTask).map((r) => r.index)).toEqual(Array.from({ length: LEDGER_TAIL_TURNS }, (_, i) => 37 + i))
    expect(tailOf(history(5, 5), namesTask)).toHaveLength(5)
    // The turn that names a task is one past the look back: it is not reached.
    expect(tailOf(history(60, LEDGER_TAIL_TURNS), namesTask)).toHaveLength(LEDGER_TAIL_TURNS)
    expect(tailOf(history(60, LEDGER_TAIL_TURNS - 1), namesTask)).toHaveLength(LEDGER_TAIL_TURNS)
  })

  it('holds while the turn it stopped at still names a task, at the look back, and at the ledger’s start', () => {
    const whole = history(40, 3)
    const cut = { count: 40, turns: tailOf(whole, namesTask) }
    expect(tailHolds(cut, namesTask)).toBe(true)
    expect(tailHolds(cut, () => false)).toBe(false)
    expect(tailHolds({ count: 60, turns: tailOf(history(60, 60), namesTask) }, () => false)).toBe(true)
    expect(tailHolds({ count: 5, turns: history(5, 5) }, () => false)).toBe(true)
    expect(tailHolds({ count: 0, turns: [] }, () => false)).toBe(true)
    expect(tailHolds({ count: 1, turns: history(2) }, namesTask)).toBe(false)
  })
})

describe('the kept file', () => {
  const kept = (id: string, turns: TurnRecord[], count = turns.length): KeptTail => ({ id, stamp: `s-${id}`, marks: 'absent', count, turns })

  it('says the tails back, one line an agent', () => {
    const tails = [kept('a', history(2)), kept('b', [turn(9, { title: 'Nine', seenAt: 4 })], 30), kept('none', [], 0)]
    const text = keptTailsText(tails)
    expect(text.split('\n')).toHaveLength(5)
    expect([...parseKeptTails(Buffer.from(text)).values()]).toEqual(tails)
  })

  it('loses one agent to a line that cannot be read, and nobody else', () => {
    const lines = keptTailsText([kept('a', history(2)), kept('b', history(3)), kept('c', history(1))]).split('\n')
    const torn = [lines[0], lines[1], lines[2].slice(0, 20), lines[3], ''].join('\n')
    expect([...parseKeptTails(Buffer.from(torn)).keys()]).toEqual(['a', 'c'])
  })

  it('keeps nothing of a line that is not a tail', () => {
    const head = JSON.stringify({ v: KEPT_TAILS_VERSION, turns: LEDGER_TAIL_TURNS })
    const lines = [
      { id: 'more-than-count', stamp: 's', marks: 'm', count: 1, turns: history(2) },
      { id: 'too-long', stamp: 's', marks: 'm', count: 99, turns: history(LEDGER_TAIL_TURNS + 1) },
      { id: 'no-turns', stamp: 's', marks: 'm', count: 3, turns: [] },
      { id: 'not-a-turn', stamp: 's', marks: 'm', count: 1, turns: [{ index: 1 }] },
      { id: 'no-marks', stamp: 's', count: 1, turns: history(1) },
      { id: '', stamp: 's', marks: 'm', count: 1, turns: history(1) },
      ['an', 'array'],
      { id: 'good', stamp: 's', marks: 'm', count: 1, turns: history(1) }
    ]
    const text = [head, ...lines.map((line) => JSON.stringify(line)), ''].join('\n')
    expect([...parseKeptTails(Buffer.from(text)).keys()]).toEqual(['good'])
  })

  it('is not read when another version wrote it', () => {
    const text = keptTailsText([kept('a', history(2))])
    const other = text.replace(`"v":${KEPT_TAILS_VERSION}`, `"v":${KEPT_TAILS_VERSION + 1}`)
    expect(parseKeptTails(Buffer.from(other)).size).toBe(0)
    expect(parseKeptTails(Buffer.from(text.replace(`"turns":${LEDGER_TAIL_TURNS}`, '"turns":8'))).size).toBe(0)
    expect(parseKeptTails(Buffer.from('not json\n')).size).toBe(0)
    expect(parseKeptTails(Buffer.alloc(0)).size).toBe(0)
  })
})

describe('a start', () => {
  function fleet(): World {
    const w = world()
    w.writer.save('short', history(3))
    w.writer.save('long', history(40, 2))
    w.writer.save('noise', history(60, 60))
    w.writer.save('titled', [turn(1), turn(2, { title: 'Second', seenAt: 77 })])
    return w
  }

  it('hands the board every agent’s tail and count, as the whole ledger says them', () => {
    const w = fleet()
    const store = w.start()
    const tails = store.loadAllTails()
    const whole = store.loadAll()
    expect([...tails.turns.keys()].sort()).toEqual(['long', 'noise', 'short', 'titled'])
    for (const [id, records] of whole) {
      expect(tails.turns.get(id)).toEqual(tailOf(records, namesTask))
      expect(tails.counts.get(id)).toBe(records.length)
    }
    expect(tails.turns.get('long')?.map((r) => r.index)).toEqual([38, 39, 40])
    expect(tails.turns.get('noise')).toHaveLength(LEDGER_TAIL_TURNS)
    expect(tails.turns.get('titled')?.at(-1)).toMatchObject({ title: 'Second', seenAt: 77 })
  })

  it('with nothing kept opens every agent’s ledger', () => {
    const w = fleet()
    const { opened } = w.started()
    expect(opened.filter((file) => file.startsWith('turns')).sort()).toEqual(
      ['long', 'noise', 'short', 'titled'].map((id) => path.join('turns', `${id}.jsonl`))
    )
  })

  it('with the tails kept opens no ledger, no annotation and no marks file, and says the same', async () => {
    const w = fleet()
    const before = await keptBy(w)
    const { tails, opened } = w.started()
    expect(opened).toEqual([])
    expect(plain(tails)).toEqual(plain(before))
  })

  it('reads again the one agent whose ledger moved since', async () => {
    const w = fleet()
    await keptBy(w)
    w.writer.save('short', [...history(3), turn(4, { prompt: 'a fourth ask' })])
    const { tails, opened } = w.started()
    expect(opened.filter((file) => file.startsWith('turns'))).toEqual([path.join('turns', 'short.jsonl')])
    expect(tails.turns.get('short')?.at(-1)?.prompt).toBe('a fourth ask')
    expect(tails.counts.get('short')).toBe(4)
    expect(tails.counts.get('long')).toBe(40)
  })

  it('reads again an agent whose reply was marked read in its marks alone', async () => {
    const w = fleet()
    await keptBy(w)
    const store = w.start()
    const last = history(3)[2]
    // The read's durable home (turn-store.ts · withMarkedReads): the ledger and the annotations stay as they were.
    writeMark('short', { identity: checkpointIdentity({ index: last.index, prompt: last.prompt, uuid: last.uuid }), seenAt: 4242 }, { dir: store.marksDir })
    const { tails, opened } = w.started()
    expect(tails.turns.get('short')?.at(-1)?.seenAt).toBe(4242)
    expect(opened.filter((file) => file.startsWith('turns'))).toEqual([path.join('turns', 'short.jsonl')])
  })

  it('reads again an agent whose annotations moved since', async () => {
    const w = fleet()
    await keptBy(w)
    w.writer.save('short', history(3).map((r, i) => (i === 2 ? { ...r, title: 'Third', seenAt: 9 } : r)))
    const { tails } = w.started()
    expect(tails.turns.get('short')?.at(-1)).toMatchObject({ title: 'Third', seenAt: 9 })
  })

  it('reads again a tail that stopped at a turn the rule no longer reads as a task', async () => {
    const w = fleet()
    await keptBy(w)
    // Under this rule only a prompt saying so names a task: three tails stopped at a turn that no longer does.
    const stricter: NamesTask = (record) => record.prompt.startsWith('really')
    const { tails, opened } = w.started({ namesTask: stricter })
    // 'noise' is as long as a tail gets: it holds under any rule, and is not opened.
    expect(opened.filter((file) => file.startsWith('turns')).sort()).toEqual(['long', 'short', 'titled'].map((id) => path.join('turns', `${id}.jsonl`)))
    expect(tails.turns.get('long')).toHaveLength(LEDGER_TAIL_TURNS)
    expect(tails.turns.get('short')).toHaveLength(3)
    expect(tails.turns.get('titled')).toHaveLength(2)
    expect(tails.turns.get('noise')).toHaveLength(LEDGER_TAIL_TURNS)
  })

  it('forgets an agent whose ledger is gone, and does not keep it again', async () => {
    const w = fleet()
    await keptBy(w)
    unlinkSync(path.join(w.dir, 'short.jsonl'))
    const { store, tails } = w.started()
    expect([...tails.turns.keys()].sort()).toEqual(['long', 'noise', 'titled'])
    await store.saveTails()
    expect([...parseKeptTails(readFileSync(w.tailsFile)).keys()].sort()).toEqual(['long', 'noise', 'titled'])
  })

  it('reads every ledger when the kept file is another version’s, and one when a line is torn', async () => {
    const w = fleet()
    await keptBy(w)
    const text = readFileSync(w.tailsFile, 'utf8')
    writeFileSync(w.tailsFile, text.replace(`"v":${KEPT_TAILS_VERSION}`, '"v":0'))
    expect(w.started().opened.filter((file) => file.startsWith('turns'))).toHaveLength(4)

    const lines = text.split('\n')
    const at = lines.findIndex((line) => line.includes('"id":"long"'))
    writeFileSync(w.tailsFile, lines.map((line, i) => (i === at ? line.slice(0, 40) : line)).join('\n'))
    const { tails, opened } = w.started()
    expect(opened.filter((file) => file.startsWith('turns'))).toEqual([path.join('turns', 'long.jsonl')])
    expect(tails.counts.get('long')).toBe(40)
  })

  it('does not remember an agent whose ledger could not be read as one with no turns', async () => {
    const w = fleet()
    disk.refuse = path.join(w.dir, 'short.jsonl')
    const store = w.start()
    expect(store.loadAllTails().turns.has('short')).toBe(false)
    await store.saveTails()
    expect(parseKeptTails(readFileSync(w.tailsFile)).has('short')).toBe(false)
    disk.refuse = null
    expect(store.loadAllTails().counts.get('short')).toBe(3)
  })

  it('keeps an empty ledger as one with no turns, and a pre-JSONL file not at all', async () => {
    const w = fleet()
    writeFileSync(path.join(w.dir, 'empty.jsonl'), '')
    writeFileSync(path.join(w.dir, 'old.json'), JSON.stringify(history(2)))
    const before = await keptBy(w)
    expect(before.turns.has('empty')).toBe(false)
    expect(before.counts.get('old')).toBe(2)
    const kept = parseKeptTails(readFileSync(w.tailsFile))
    expect(kept.get('empty')).toMatchObject({ count: 0, turns: [] })
    expect(kept.has('old')).toBe(false)
    const { tails, opened } = w.started()
    expect(opened).toEqual([path.join('turns', 'old.json')])
    expect(plain(tails)).toEqual(plain(before))
  })

  it('keeps the tails by itself a moment after it read them', async () => {
    const w = fleet()
    w.start({ saveTailsMs: 5 }).loadAllTails()
    await vi.waitFor(() => expect(existsSync(w.tailsFile)).toBe(true))
    expect([...parseKeptTails(readFileSync(w.tailsFile)).keys()].sort()).toEqual(['long', 'noise', 'short', 'titled'])
    expect(w.started().opened).toEqual([])
  })

  it('keeps nothing where no file is named', () => {
    const w = fleet()
    const store = new TurnStore(w.dir, undefined, undefined, { saveTailsMs: 1 })
    expect(store.loadAllTails().turns.get('noise')).toHaveLength(LEDGER_TAIL_TURNS)
    // No rule: none names a task, and a tail is the newest of the look back.
    expect(store.loadAllTails().turns.get('long')).toHaveLength(LEDGER_TAIL_TURNS)
    expect(existsSync(w.tailsFile)).toBe(false)
  })
})

describe('a run', () => {
  const RECHECK = 30_000

  it('answers with the same maps while nothing moved, and moves one agent when its turn lands', async () => {
    const w = world()
    w.writer.save('a', history(2))
    w.writer.save('b', history(2))
    const store = w.start({ recheckMs: RECHECK })
    const first = store.loadAllTails()
    expect(store.loadAllTails()).toBe(first)
    w.writer.save('b', history(3))
    const second = store.loadAllTails()
    expect(second).not.toBe(first)
    expect(second.counts.get('b')).toBe(3)
    expect(second.turns.get('a')).toBe(first.turns.get('a'))
    expect(first.counts.get('b')).toBe(2)
    w.writer.save('c', history(1))
    expect([...store.loadAllTails().turns.keys()].sort()).toEqual(['a', 'b', 'c'])
  })

  it('drops a removed agent at once', () => {
    const w = world()
    w.writer.save('a', history(2))
    w.writer.save('b', history(2))
    const store = w.start({ recheckMs: RECHECK })
    expect(store.loadAllTails().turns.size).toBe(2)
    store.remove('a')
    const after = store.loadAllTails()
    expect([...after.turns.keys()]).toEqual(['b'])
    expect(after.counts.has('a')).toBe(false)
  })

  it('finds a ledger another process wrote once it is named', () => {
    const w = world()
    w.writer.save('a', history(2))
    const store = w.start({ recheckMs: RECHECK })
    store.loadAllTails()
    mkdirSync(w.dir, { recursive: true })
    appendFileSync(path.join(w.dir, 'theirs.jsonl'), `${JSON.stringify(turn(1))}\n`)
    expect(store.loadAllTails().turns.has('theirs')).toBe(false)
    noteLedgerWrite('theirs') // ledger-watch.ts, or the store's own recheck
    expect(store.loadAllTails().counts.get('theirs')).toBe(1)
  })

  it('reads the whole ledger an agent at a time for a search, once', async () => {
    const w = world()
    for (const id of ['a', 'b', 'c']) w.writer.save(id, history(4))
    await keptBy(w)
    const { store } = w.started({ recheckMs: RECHECK })
    disk.opened = []
    const both = [store.warmAll(), store.warmAll()]
    expect(both[0]).toBe(both[1])
    await Promise.all(both)
    expect(disk.opened.filter((file) => file.startsWith(w.dir)).map((file) => path.basename(file)).sort()).toEqual(['a.jsonl', 'b.jsonl', 'c.jsonl'])
    disk.opened = []
    expect([...store.loadAll().keys()].sort()).toEqual(['a', 'b', 'c'])
    expect(store.loadAll().get('a')).toHaveLength(4)
    await store.warmAll()
    expect(disk.opened.filter((file) => file.startsWith(w.dir))).toEqual([])
  })
})

describe('a row drawn from a tail', () => {
  const NOW = 1_800_000_000_000
  const ids = ['plain', 'noisy', 'buried', 'unread']
  const whole = new Map<string, TurnRecord[]>([
    ['plain', history(30)],
    ['noisy', history(30, 5).map((r, i) => (i === 24 ? { ...r, title: 'The task' } : r))],
    ['buried', history(80, 40)],
    ['unread', [...history(6), turn(7, { reply: '# Done\n\nAll of it.' })]]
  ])
  const tails: LedgerTails = {
    turns: new Map([...whole].map(([id, records]) => [id, tailOf(records, namesTask)])),
    counts: new Map([...whole].map(([id, records]) => [id, records.length]))
  }

  it('is the board’s row from the whole ledger', () => {
    const registry: BoardAgentMeta[] = ids.map((id) => ({
      id,
      name: id,
      preset: 'Claude Code',
      role: null,
      cwd: '/work',
      workspaceId: 'w1',
      workspaceName: 'W',
      orch: false,
      active: true
    }))
    const rows = (ledger: ReadonlyMap<string, readonly TurnRecord[]>, counts?: ReadonlyMap<string, number>) =>
      mergeBoard({ live: [], probe: new Map(), ledger, counts, registry, activeWorkspaceId: 'w1', now: NOW, windowMs: NOW })
    const fromTails = rows(tails.turns, tails.counts)
    const fromWhole = rows(whole)
    const except = (list: typeof fromTails, id: string) => list.filter((row) => row.terminalId !== id)
    expect(except(fromTails, 'buried')).toEqual(except(fromWhole, 'buried'))
    // The one row that differs: its newest prompts are noise for as far as a task line looks back
    // (fleet/lines.ts · TASK_LOOKBACK). The board showed the turn before those; it shows the last one.
    const buried = (list: typeof fromTails) => list.find((row) => row.terminalId === 'buried')
    expect(buried(fromWhole)?.task).toMatchObject({ summary: 'ask 40', turnIndex: 40 })
    expect(buried(fromTails)?.task).toMatchObject({ summary: '', turnIndex: 80 })
    expect({ ...buried(fromTails), task: null }).toEqual({ ...buried(fromWhole), task: null })
    expect(buried(fromTails)?.turnCount).toBe(80)
    // Without the counts a tail is all the board knows of.
    expect(rows(tails.turns).find((row) => row.terminalId === 'plain')?.turnCount).toBe(1)
  })

  it('is the fleet’s row from the whole ledger', () => {
    const state: WorkspaceState = {
      name: 'w',
      dir: '/work',
      dirs: ['/work'],
      nodes: ids.map((id) => terminal(id, id, 'claude')) as CanvasNode[],
      connections: []
    }
    const input = (ledger: FleetInput['ledger'], turnCounts?: FleetInput['turnCounts']): FleetInput => ({
      workspaces: [{ meta: { id: 'w1', name: 'w1', dir: '/work', dirs: ['/work'], createdAt: 0 } as unknown as FleetInput['workspaces'][number]['meta'], state }],
      focusedWorkspaceId: 'w1',
      live: new Map(),
      probe: new Map(),
      ledger,
      turnCounts,
      tuning: () => null,
      harnessOf: () => 'claude',
      memory: new Map(),
      now: NOW
    })
    const fromTails = buildFleet(input(tails.turns, tails.counts)).workspaces
    expect(fromTails).toEqual(buildFleet(input(whole)).workspaces)
    const agents = fromTails[0].agents
    expect(agents.find((agent) => agent.id === 'buried')).toMatchObject({ turns: 80, task: null })
    expect(agents.find((agent) => agent.id === 'noisy')).toMatchObject({ turns: 30, task: 'ask 25' })
    expect(agents.find((agent) => agent.id === 'unread')).toMatchObject({ turns: 7, reply: 'Done', phase: 'replied' })
  })

  it('reaches the board from a store that keeps tails, and the whole ledger from one that does not', () => {
    const base = { store: { focusedId: 'w1' }, turns: { listVerified: () => [] }, agents: { list: () => [] } }
    const all = new Map([['a', history(3)]])
    const kept: LedgerTails = { turns: new Map([['a', history(3).slice(2)]]), counts: new Map([['a', 3]]) }
    const withTails = boardSourcesFrom({ ...base, turnStore: { loadAll: () => all, loadAllTails: () => kept } })
    expect(withTails.ledger()).toBe(kept.turns)
    expect(withTails.turnCounts?.()).toBe(kept.counts)
    const without = boardSourcesFrom({ ...base, turnStore: { loadAll: () => all } })
    expect(without.ledger()).toBe(all)
    expect(without.turnCounts).toBeUndefined()
  })
})

describe('the daemon', () => {
  const source = (file: string): string => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', file), 'utf8')

  it('keeps the tails in its home under the fleet’s own rule, and reads the whole ledger before a search', () => {
    const index = source('index.ts')
    expect(index).toMatch(/tailsFile: path\.join\(cookrewHome\(\), LEDGER_TAILS_FILE\)/)
    expect(index).toMatch(/namesTask: \(record\) => promptLine\(record\.prompt\) !== ''/)
    expect(index).toMatch(/await turnStore\.warmAll\(\)\s+return \[\.\.\.searchTurns\(\{ ledger: turnStore\.loadAll\(\)/)
  })
})
