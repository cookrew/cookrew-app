// The daemon's hot reads answer from what they already know (2026-12-25). Each
// of these caches is only worth having if a change is never missed: what this
// process writes is seen on the very next read, what another process writes is
// seen within the stated window, and a kept row says what a fresh one would.
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fleetTuning, TuningCache } from '../src/main/agent-tuning'
import { findClaudeSessionHome, forgetClaudeSessionHomes } from '../src/main/claude-session-home'
import { buildFleet, type FleetInput, type PhaseMemory } from '../src/main/fleet/build'
import { RowMemo } from '../src/main/fleet/row-memo'
import { ledgerIdOf, watchLedgers } from '../src/main/ledger-watch'
import { ScrapeHistoryStore } from '../src/main/scrape-history'
import { createScrubber } from '../src/main/scrub'
import { WorkspaceStore } from '../src/main/store'
import { TurnStore } from '../src/main/turn-store'
import type { CanvasNode, TerminalNodeData, WorkspaceState } from '../src/shared/model'
import type { TerminalActivity, TurnRecord } from '../src/shared/turn'
import { activity, browser, note, terminal } from './fleet-fixture'

let clock = 0
beforeEach(() => {
  clock = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})
afterEach(() => vi.restoreAllMocks())

const temp = (name: string): string => mkdtempSync(path.join(tmpdir(), `cookrew-${name}-`))
const card = (id: string): TerminalNodeData => terminal(id, id, 'claude') as TerminalNodeData

describe('a node looked up across every workspace', () => {
  const RECHECK = 1_000
  function world() {
    const base = temp('hot-store')
    const store = new WorkspaceStore(base, { parkedRecheckMs: RECHECK, multiInstance: false })
    const home = store.focusedId
    const parked = store.createWorkspace('Parked', '/work/parked').id
    if (store.focusedId !== home) store.switchWorkspace(home)
    return { base, store, home, parked, file: path.join(base, 'workspaces', parked, 'workspace.json') }
  }

  it('sees this process add, change and remove a card at once, resident or parked', () => {
    const { store, parked } = world()
    expect(store.nodeAcrossWorkspaces('a')).toBeUndefined()
    store.addNode(card('a'))
    expect(store.nodeAcrossWorkspaces('a')?.workspaceId).toBe(store.focusedId)
    store.updateNode('a', { brief: 'moved' })
    expect((store.nodeAcrossWorkspaces('a')?.node as TerminalNodeData).brief).toBe('moved')
    store.addNodeToWorkspace(parked, card('p'))
    expect(store.nodeAcrossWorkspaces('p')?.workspaceId).toBe(parked)
    store.removeNode('a')
    expect(store.nodeAcrossWorkspaces('a')).toBeUndefined()
  })

  it('follows a canvas through a switch, and forgets a deleted workspace', () => {
    const { store, home, parked } = world()
    store.addNodeToWorkspace(parked, card('p'))
    expect(store.nodeAcrossWorkspaces('p')?.workspaceId).toBe(parked)
    store.switchWorkspace(parked)
    store.updateNode('p', { brief: 'while resident' })
    store.switchWorkspace(home) // evicts it: the parse from before the switch must not come back
    expect((store.nodeAcrossWorkspaces('p')?.node as TerminalNodeData).brief).toBe('while resident')
    store.removeWorkspace(parked)
    expect(store.nodeAcrossWorkspaces('p')).toBeUndefined()
  })

  it('sees what another process wrote once the window is over', () => {
    const { store, parked, file } = world()
    store.addNodeToWorkspace(parked, card('p'))
    expect(store.nodeAcrossWorkspaces('theirs')).toBeUndefined()
    const state = JSON.parse(readFileSync(file, 'utf8')) as WorkspaceState
    writeFileSync(file, JSON.stringify({ ...state, nodes: [...state.nodes, card('theirs')] }))
    clock += RECHECK + 1
    expect(store.nodeAcrossWorkspaces('theirs')?.workspaceId).toBe(parked)
  })
})

describe('the whole ledger', () => {
  const RECHECK = 30_000
  const turn = (index: number, extra: Partial<TurnRecord> = {}): TurnRecord => ({
    index,
    prompt: `ask ${index}`,
    reply: `answer ${index}`,
    startedAt: index,
    endedAt: index + 1,
    ...extra
  })
  function world() {
    const dir = path.join(temp('hot-ledger'), 'turns')
    const reader = new TurnStore(dir, undefined, undefined, { recheckMs: RECHECK })
    return { dir, reader, writer: new ScrapeHistoryStore(dir, reader.annotationsDir) }
  }

  it('is the same answer while nothing moved, and a new one when a turn lands', () => {
    const { reader, writer } = world()
    writer.save('a', [turn(1)])
    const first = reader.loadAll()
    expect(reader.loadAll()).toBe(first)
    writer.save('b', [turn(1)])
    const second = reader.loadAll()
    expect(second).not.toBe(first)
    expect([...second.keys()].sort()).toEqual(['a', 'b'])
    expect(second.get('a')).toBe(first.get('a'))
    expect(first.has('b')).toBe(false)
  })

  it('sees a reply marked read at once, though the ledger file itself did not move', () => {
    const { reader, writer } = world()
    writer.save('a', [turn(1)])
    expect(reader.loadAll().get('a')?.[0].seenAt).toBeUndefined()
    writer.save('a', [turn(1, { seenAt: 42 })])
    expect(reader.loadAll().get('a')?.[0].seenAt).toBe(42)
  })

  it('drops a removed agent at once, and finds another process’s files once the window is over', async () => {
    const { dir, reader, writer } = world()
    writer.save('a', [turn(1)])
    expect(reader.loadAll().size).toBe(1)
    reader.remove('a')
    expect(reader.loadAll().size).toBe(0)
    writeFileSync(path.join(dir, 'theirs.jsonl'), `${JSON.stringify(turn(1))}\n`)
    expect(reader.loadAll().has('theirs')).toBe(false)
    clock += RECHECK + 1
    reader.loadAll() // the look goes on behind this answer
    await vi.waitFor(() => expect(reader.loadAll().has('theirs')).toBe(true))
    unlinkSync(path.join(dir, 'theirs.jsonl'))
    clock += RECHECK + 1
    reader.loadAll()
    await vi.waitFor(() => expect(reader.loadAll().has('theirs')).toBe(false))
  })

  it('a recheck that finds nothing keeps the very same answer', async () => {
    const { dir, reader, writer } = world()
    writer.save('a', [turn(1, { seenAt: 5 })])
    writeFileSync(path.join(dir, 'old.json'), JSON.stringify([turn(1)]))
    const settled = async (): Promise<Map<string, TurnRecord[]>> => {
      clock += RECHECK + 1
      reader.loadAll()
      await new Promise((resolve) => setTimeout(resolve, 60))
      return reader.loadAll()
    }
    await settled() // the walk
    const first = await settled() // the recheck meets the pre-JSONL file
    expect([...first.keys()].sort()).toEqual(['a', 'old'])
    expect(await settled()).toBe(first)
  })
})

describe('a ledger written by another process', () => {
  it('names the agent a file is for, and nothing for other files', () => {
    expect(['a-1.jsonl', 'a-1.json', 'a-1.log.jsonl'].map(ledgerIdOf)).toEqual(['a-1', 'a-1', 'a-1'])
    expect(['a-1.json.tmp', '.DS_Store', 'notes.txt', 'a.bak.jsonl'].map(ledgerIdOf)).toEqual([null, null, null, null])
  })

  it('is seen as it lands, with the clock standing still; a folder that is not there is no error', async () => {
    const dir = path.join(temp('hot-watch'), 'turns')
    mkdirSync(dir)
    const reader = new TurnStore(dir, undefined, undefined, { recheckMs: 30_000 })
    const stop = watchLedgers([dir, reader.annotationsDir])
    try {
      expect(reader.loadAll().size).toBe(0)
      const line = `${JSON.stringify({ index: 1, prompt: 'p', reply: 'r', startedAt: 1, endedAt: 2 })}\n`
      // Written again until it is told: a watch may start a moment after watch() returns.
      await vi.waitFor(
        () => {
          writeFileSync(path.join(dir, 'theirs.jsonl'), line)
          expect(reader.loadAll().has('theirs')).toBe(true)
        },
        { timeout: 4_000, interval: 50 }
      )
    } finally {
      stop()
    }
  })
})

describe('fleet rows kept between builds', () => {
  const base = (): FleetInput => ({
    workspaces: [],
    focusedWorkspaceId: 'w1',
    live: new Map(),
    probe: new Map(),
    ledger: new Map(),
    tuning: () => null,
    harnessOf: () => 'claude',
    memory: new Map(),
    now: 1
  })
  const meta = (id: string) => ({ id, name: id, dir: '/work', dirs: ['/work'], createdAt: 0 }) as unknown as FleetInput['workspaces'][number]['meta']
  const canvas = (nodes: CanvasNode[], connections: WorkspaceState['connections'] = []): WorkspaceState => ({
    name: 'w',
    dir: '/work',
    dirs: ['/work'],
    nodes,
    connections
  })

  it('says exactly what a fresh build would, through a long run of random changes', () => {
    const metas = [meta('w1'), meta('w2')]
    const rows = new RowMemo()
    // A fixed sequence: a failure is the same failure every time.
    let seed = 7
    const pick = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    const agent = (i: number): string => `a${i}`
    let states = metas.map((_, w) =>
      canvas(
        [...[0, 1, 2, 3].map((i) => card(agent(w * 4 + i))), note(`n${w}`, 'plan'), browser(`b${w}`, 'Docs', ['https://a.test/x'])],
        [{ id: `c${w}`, a: agent(w * 4), b: `n${w}` }]
      )
    )
    let live = new Map<string, TerminalActivity>()
    let ledger = new Map<string, readonly TurnRecord[]>()
    let stateful = new Set<string>()
    let kept: ReadonlyMap<string, PhaseMemory> = new Map()
    let fresh: ReadonlyMap<string, PhaseMemory> = new Map()
    let focus = 'w1'
    let model = 'm1'
    for (let step = 0; step < 600; step += 1) {
      const id = agent(pick(8))
      const w = pick(2)
      const change = pick(9)
      if (change === 0) live = new Map([...live, [id, activity(id, 'thinking', { prompt: `do ${step}`, turnStartedAt: step })]])
      if (change === 1) live = new Map([...live, [id, activity(id, 'waiting', { glance: { message: `m ${step}` } as never })]])
      if (change === 2) live = new Map([...live].filter(([k]) => k !== id))
      if (change === 3) ledger = new Map([...ledger, [id, [...(ledger.get(id) ?? []), { index: step, prompt: `p ${step}`, reply: `r ${step}`, startedAt: step, endedAt: step + 1 }]]])
      if (change === 4) states = states.map((s, i) => (i === w ? { ...s, nodes: s.nodes.map((n) => (n.kind === 'note' ? { ...n, content: `note ${step}` } : n)) } : s))
      if (change === 5) states = states.map((s, i) => (i === w ? { ...s, nodes: s.nodes.map((n) => (n.id === id ? { ...n, name: `N${step}` } : n)) } : s))
      if (change === 6) states = states.map((s, i) => (i === w ? { ...s, connections: pick(2) ? [] : [{ id: 'x', a: agent(w * 4 + 1), b: `b${w}` }, { id: 'y', a: agent(w * 4 + 2), b: `b${w}` }] } : s))
      if (change === 7) stateful = stateful.has(id) ? new Set() : new Set([id])
      if (change === 8) [focus, model] = [pick(2) ? 'w1' : 'w2', `m${pick(3)}`]
      const input: FleetInput = {
        ...base(),
        workspaces: metas.map((m, i) => ({ meta: m, state: states[i] })),
        focusedWorkspaceId: focus,
        live,
        ledger,
        tuning: () => ({ model, effort: null, at: null }) as never,
        stateful: () => stateful,
        now: step
      }
      const a = buildFleet({ ...input, memory: kept, rows })
      const b = buildFleet({ ...input, memory: fresh })
      expect(a, `step ${step}, change ${change}`).toEqual(b)
      kept = a.memory
      fresh = b.memory
    }
  })

  it('hands back the same row while its facts hold, and hides a secret sealed a moment ago', () => {
    const rows = new RowMemo()
    let secrets: string[] = []
    const scrub = createScrubber({ secrets: () => secrets, env: {}, now: () => 0 })
    const input: FleetInput = {
      ...base(),
      workspaces: [{ meta: meta('w1'), state: canvas([{ ...card('a'), brief: 'use hunter2-hunter2 to sign in' } as CanvasNode]) }],
      rows,
      scrub
    }
    const first = buildFleet(input).workspaces[0]
    expect(first.agents[0].task).toContain('hunter2-hunter2')
    expect(buildFleet(input).workspaces[0]).toBe(first)
    secrets = ['hunter2-hunter2']
    scrub.invalidate() // what SecretsStore.onChange does
    expect(buildFleet(input).workspaces[0].agents[0].task).toBe('use [redacted] to sign in')
  })
})

describe('finding where claude filed a session', () => {
  it('lists the project dirs once for a burst, and finds a file that appears later', () => {
    forgetClaudeSessionHomes()
    const projects = path.join(temp('hot-home'), 'projects')
    const dir = path.join(projects, '-work-a')
    mkdirSync(dir, { recursive: true })
    const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    let now = Date.now()
    const find = (n: number) => findClaudeSessionHome(id(n), { projectsDir: projects, now: () => now })
    writeFileSync(path.join(dir, `${id(1)}.jsonl`), '{}\n')
    expect(find(1)?.file).toBe(path.join(dir, `${id(1)}.jsonl`))
    expect(find(2)).toBeNull()
    writeFileSync(path.join(dir, `${id(2)}.jsonl`), '{}\n')
    now += 5_001 // a miss is asked again after MISS_RETRY_MS
    expect(find(2)?.file).toBe(path.join(dir, `${id(2)}.jsonl`))
  })

  it('finds a file filed in the same tick as the look before it, which the dir\'s mtime does not show', () => {
    forgetClaudeSessionHomes()
    const projects = path.join(temp('hot-tick'), 'projects')
    const dir = path.join(projects, '-work-a')
    mkdirSync(dir, { recursive: true })
    const id = '00000000-0000-4000-8000-000000000003'
    const tick = new Date()
    let now = tick.getTime()
    const find = () => findClaudeSessionHome(id, { projectsDir: projects, now: () => now })
    utimesSync(dir, tick, tick)
    expect(find()).toBeNull()
    writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n')
    utimesSync(dir, tick, tick) // a clock of 16 ms, as on Windows: both changes have one time
    now += 5_001
    expect(find()?.file).toBe(path.join(dir, `${id}.jsonl`))
  })
})

describe('the fleet’s dials', () => {
  it('reads only agents that have a card', () => {
    const asked: string[] = []
    const cache = { of: ({ id }: { id: string }) => (asked.push(id), null), settle: () => undefined } as unknown as TuningCache
    const entries = ['gone', 'here'].map((id) => ({ id, command: 'claude', cwd: '/work', sessionRef: null }))
    expect(fleetTuning(entries, cache, (id) => id === 'here')).toEqual({})
    expect(asked).toEqual(['here'])
  })
})
