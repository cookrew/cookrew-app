// THE HITL BAR HOLDS WHAT NEEDS YOU ON THE ACCOUNT'S OTHER MACHINES (owner,
// 2026-11-16; plan docs/hitl-cross-workspace-2026-11-15 · v6.2 phase 6). AGENTS:
// each other machine's waiting agents and unread replies, off its fleet snapshot
// (the fleet store's, read slowly while the bar is mounted). ARTIFACTS: what an
// agent changed there, off that machine's own activity log, through one
// allow-listed read. Every entry is that machine's: keyed by machine and id,
// seen in that machine's own book, opened in that machine's view.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetAgent, FleetSnapshot, FleetWorkspace } from '../src/shared/fleet'
import { remoteMachineCall } from '../src/shared/remote-machine-calls'
import { EMPTY_BOOK, foldSeen, rowsOfMarks, type SeenBook } from '../src/renderer/src/zoom/bar-seen'
import { ARTIFACT_TYPES, ENDING_TYPES, type LogEvent } from '../src/renderer/src/zoom/hitl-artifacts'
import {
  createRemoteArtifactFeed,
  eventsOf,
  HITL_REMOTE_MS,
  oneOrder,
  REMOTE_BOOK_ROUTE,
  REMOTE_EVENTS_ROUTE,
  remoteAgentLabel,
  remoteAgentsOf,
  remoteItemLabel,
  remoteItemsOf,
  remoteKey,
  machineMark,
  type RemoteMachineRead
} from '../src/renderer/src/zoom/remote-hitl'
import { createHitlWant } from '../src/renderer/src/zoom/remote-hitl-want'
import { buildFleet, type FleetInput } from '../src/main/fleet/build'
import type { WorkspaceMeta } from '../src/shared/model'

const MINI = '0f8c7b1e-1234-4abc-9def-0123456789ab'
const ATTIC = '1a2b3c4d-1234-4abc-9def-0123456789ab'

const agent = (id: string, phase: FleetAgent['phase'], since: number | null, over: Partial<FleetAgent> = {}): FleetAgent => ({
  id, name: `agent ${id}`, harness: 'claude', model: null, orch: false, phase, phaseSource: 'live', phaseSince: since,
  task: 'a task', reply: 'a reply', turns: 1, attachments: [], ...over
})
const ws = (id: string, agents: FleetAgent[], over: Partial<FleetWorkspace> = {}): FleetWorkspace => ({
  id, name: `GOAT ${id}`, icon: null, state: 'background', agents, loose: [], counts: { agents: agents.length, notes: 0, browsers: 0 }, ...over
})
const snap = (workspaces: FleetWorkspace[], at = 1000): FleetSnapshot => ({
  v: 1, rev: 1, at, machine: { name: 'Mac mini.local', appVersion: '0.6.8', profile: { kind: 'desktop', model: null, label: null, vendor: null, os: 'darwin', osVersion: null, arch: 'arm64', cpus: null, memoryGb: null, evidence: [] } },
  focusedWorkspaceId: null, workspaces
})
const machine = (id: string, name: string, workspaces: FleetWorkspace[]): RemoteMachineRead => ({ id, name, snapshot: snap(workspaces) })
const ev = (type: string, id: string, at: number, over: Partial<LogEvent> = {}): LogEvent => ({
  type, entityId: id, entityName: `card ${id}`, workspaceId: 'w1', workspaceName: 'GOAT w1', actor: 'agent', timestamp: at, ...over
})

describe('the AGENTS of another machine', () => {
  it('waiting and unread replies only, from its fleet snapshot, keyed by machine and id', () => {
    const reads = [machine(MINI, 'Mac mini', [ws('w1', [agent('a', 'waiting', 50), agent('b', 'replied', 70), agent('c', 'thinking', 90), agent('d', 'idle', 10), agent('e', 'offline', 5)])])]
    const out = remoteAgentsOf(reads)
    expect(out.map((e) => [e.agentId, e.why, e.at])).toEqual([['a', 'waiting', 50], ['b', 'reply', 70]])
    expect(out[0]).toMatchObject({ key: remoteKey(MINI, 'a'), machineId: MINI, machineName: 'Mac mini', workspaceId: 'w1', workspaceName: 'GOAT w1' })
  })

  it('the same id on two machines is two entries, never merged by id or name', () => {
    const reads = [machine(MINI, 'Mac mini', [ws('w1', [agent('a', 'waiting', 1)])]), machine(ATTIC, 'Attic', [ws('w1', [agent('a', 'waiting', 2)])])]
    const keys = remoteAgentsOf(reads).map((e) => e.key)
    expect(new Set(keys).size).toBe(2)
    expect(remoteKey(MINI, 'a')).not.toBe(remoteKey(ATTIC, 'a'))
    expect(remoteKey(MINI, 'a')).not.toBe('a')
  })

  it("a served workspace is a customer's: none of its agents are here", () => {
    const reads = [machine(MINI, 'Mac mini', [ws('w1', [agent('a', 'waiting', 1)], { served: true }), ws('w2', [agent('b', 'waiting', 1)])])]
    expect(remoteAgentsOf(reads).map((e) => e.agentId)).toEqual(['b'])
  })

  it('a workspace from a desktop older than the served mark is not served: its agents and artifacts are here', () => {
    const older = ws('w1', [agent('a', 'waiting', 1)])
    expect('served' in older).toBe(false)
    const read = machine(MINI, 'Mac mini', [older])
    expect(remoteAgentsOf([read]).map((e) => e.agentId)).toEqual(['a'])
    const items = remoteItemsOf(read, eventsOf({ events: [ev('note.updated', 'n', 20)] }), { ...EMPTY_BOOK, cutoff: 0 }, 0)
    expect(items.map((e) => e.id)).toEqual(['n'])
  })

  it('a phase with no time takes the snapshot time', () => {
    const out = remoteAgentsOf([machine(MINI, 'Mac mini', [ws('w1', [agent('a', 'waiting', null)])])])
    expect(out[0].at).toBe(1000)
  })

  it('says where it is: its workspace and its machine', () => {
    const [e] = remoteAgentsOf([machine(MINI, 'Mac mini', [ws('w1', [agent('a', 'waiting', 1)], { name: 'GOAT Team' })])])
    expect(remoteAgentLabel(e)).toBe('agent a, needs you, in GOAT Team, on Mac mini')
    const [r] = remoteAgentsOf([machine(MINI, 'Mac mini', [ws('w1', [agent('b', 'replied', 1)], { name: 'GOAT Team' })])])
    expect(remoteAgentLabel(r)).toBe('agent b, replied, in GOAT Team, on Mac mini')
    expect(machineMark('mac mini')).toBe('M')
    expect(machineMark('  ')).toBe('?')
  })
})

describe('the ARTIFACTS of another machine', () => {
  const book = (over: Partial<SeenBook> = {}): SeenBook => ({ ...EMPTY_BOOK, cutoff: 0, ...over })
  const read = machine(MINI, 'Mac mini', [ws('w1', []), ws('w2', [], { served: true })])

  it("an agent's change there after the starting point, keyed by machine and id", () => {
    const items = remoteItemsOf(read, eventsOf({ events: [ev('note.updated', 'n', 20), ev('browser.navigated', 'b', 30)] }), book(), 0)
    expect(items.map((e) => [e.id, e.kind, e.at])).toEqual([['b', 'browser', 30], ['n', 'note', 20]])
    expect(items[0]).toMatchObject({ key: remoteKey(MINI, 'b'), machineId: MINI, machineName: 'Mac mini', workspaceName: 'GOAT w1' })
  })

  it("seen in that machine's own book; nothing before its starting point; nothing until it has one", () => {
    const events = eventsOf({ events: [ev('note.updated', 'n', 20), ev('note.updated', 'm', 40)] })
    // Looked at there (that machine's log says so, whichever surface looked).
    const lookedAt = foldSeen(book(), rowsOfMarks([{ kind: 'read', what: 'item', id: 'n', at: 20 }], 21))
    expect(remoteItemsOf(read, events, lookedAt, 0).map((e) => e.id)).toEqual(['m'])
    expect(remoteItemsOf(read, events, book({ cutoff: 30 }), 0).map((e) => e.id)).toEqual(['m'])
    expect(remoteItemsOf(read, events, EMPTY_BOOK, 0)).toEqual([])
    // Put off there: held until it runs out.
    const later = foldSeen(book(), rowsOfMarks([{ kind: 'snooze', what: 'item', id: 'm', at: 40, until: 500 }], 41))
    expect(remoteItemsOf(read, events, later, 100).map((e) => e.id)).toEqual(['n'])
    expect(remoteItemsOf(read, events, later, 500).map((e) => e.id)).toEqual(['m', 'n'])
  })

  it("the owner's own changes, a served workspace's and an unknown one's are not news; a deletion ends one", () => {
    const events = eventsOf({
      events: [
        ev('note.updated', 'own', 20, { actor: 'user' }),
        ev('note.updated', 'served', 20, { workspaceId: 'w2' }),
        ev('note.updated', 'lost', 20, { workspaceId: 'gone' }),
        ev('note.created', 'del', 20), ev('note.deleted', 'del', 25)
      ]
    })
    expect(remoteItemsOf(read, events, book(), 0)).toEqual([])
  })

  it('reads only well-formed rows, and at most a bounded number', () => {
    expect(eventsOf(null).entries.size).toBe(0)
    expect(eventsOf({ events: 'no' }).entries.size).toBe(0)
    expect(eventsOf({ events: [{ type: 'note.created' }, ev('note.created', 'n', 1)] }).entries.size).toBe(1)
  })

  it('says where it is', () => {
    const [e] = remoteItemsOf(read, eventsOf({ events: [ev('note.updated', 'n', 20, { entityName: 'Plan' })] }), book(), 0)
    expect(remoteItemLabel(e)).toBe('Note: Plan, in GOAT w1, on Mac mini, new')
  })
})

describe('one order across this machine and the others', () => {
  it('waiting first, then replies and news, newest first within, whichever machine', () => {
    const order = oneOrder([
      { key: 'l-reply', why: 'reply' as const, at: 90 },
      { key: 'r-wait-old', why: 'waiting' as const, at: 10 },
      { key: 'l-wait', why: 'waiting' as const, at: 50 },
      { key: 'r-reply', why: 'reply' as const, at: 95 }
    ])
    expect(order.map((e) => e.key)).toEqual(['l-wait', 'r-wait-old', 'r-reply', 'l-reply'])
  })
})

describe("the read of another machine's log", () => {
  it('one allow-listed route, the same each time (its tag makes an unchanged log a 304)', () => {
    expect(REMOTE_EVENTS_ROUTE).toBe(`api/events/query?types=${[...ARTIFACT_TYPES, ...ENDING_TYPES].join(',')}&limit=300`)
    expect(remoteMachineCall('GET', REMOTE_EVENTS_ROUTE)).not.toBeNull()
  })

  it('the allow-list takes that one route and nothing else: no secret or account rows, no unbounded read, no counts walk', () => {
    const refused = [
      'api/events/query',
      'api/events/query?limit=9999',
      'api/events/query?type=secret.read',
      'api/events/query?type=account.login',
      'api/events/query?types=secret.read,note.created&limit=300',
      'api/events/query?type=note.created&limit=200',
      'api/events/query?types=note.created,browser.closed&since=5&limit=10',
      REMOTE_EVENTS_ROUTE.replace('limit=300', 'limit=301'),
      REMOTE_EVENTS_ROUTE.replace('limit=300', 'limit=3000'),
      `${REMOTE_EVENTS_ROUTE}&since=1`,
      `${REMOTE_EVENTS_ROUTE}&workspaceId=w1`,
      REMOTE_EVENTS_ROUTE.replace('note.created,', ''),
      REMOTE_EVENTS_ROUTE.replace('note.created', 'note_created'),
      `x${REMOTE_EVENTS_ROUTE}`,
      'api/events/query/../fleet'
    ]
    for (const route of refused) expect(remoteMachineCall('GET', route), route).toBeNull()
    expect(remoteMachineCall('POST', REMOTE_EVENTS_ROUTE)).toBeNull()
  })
})

describe('the feed of the other machines’ logs', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const setup = (answer: (machineId: string) => { status: number; body: unknown }) => {
    const call = vi.fn(async (machineId: string, _route: string) => answer(machineId))
    let machines: string[] = [MINI]
    let round: ((ids: readonly string[]) => void) | null = null
    const cutoffs: [string, number][] = []
    const books = new Map<string, SeenBook>()
    const feed = createRemoteArtifactFeed({
      call,
      machines: () => machines,
      rounds: (cb) => ((round = cb), () => void (round = null)),
      cutoffOf: (id) => books.get(id)?.cutoff ?? null,
      onCutoff: (id, at) => {
        cutoffs.push([id, at])
        books.set(id, { ...EMPTY_BOOK, cutoff: at })
      }
    })
    /** The fleet store read the other machines (its own clock: only while a bar or the Devices side wants them, page seen). */
    const tick = async (): Promise<void> => {
      round?.(machines)
      await vi.advanceTimersByTimeAsync(0)
    }
    return { call, feed, cutoffs, tick, listening: () => round !== null, setMachines: (next: string[]) => (machines = next) }
  }

  it("reads on the fleet store's own rounds, no clock of its own, at most once per HITL_REMOTE_MS a machine", async () => {
    const { call, feed, tick, listening } = setup(() => ({ status: 200, body: { events: [] } }))
    expect(listening()).toBe(false)
    const off = feed.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(call).not.toHaveBeenCalled()
    await tick()
    expect(call.mock.calls).toEqual([[MINI, REMOTE_EVENTS_ROUTE]])
    // The Devices pace (5 s) does not make it read faster.
    await vi.advanceTimersByTimeAsync(5_000)
    await tick()
    expect(call).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(HITL_REMOTE_MS)
    await tick()
    expect(call).toHaveBeenCalledTimes(2)
    // No bar: it hears no rounds.
    off()
    expect(listening()).toBe(false)
  })

  it("first sight of a machine starts its book at that machine's own newest change: no flood", async () => {
    const { feed, cutoffs, tick } = setup(() => ({ status: 200, body: { events: [ev('note.created', 'n', 40), ev('note.deleted', 'x', 99), ev('note.updated', 'n', 70)] } }))
    feed.subscribe(() => undefined)
    await tick()
    expect(cutoffs).toEqual([[MINI, 70]])
    await vi.advanceTimersByTimeAsync(HITL_REMOTE_MS)
    await tick()
    expect(cutoffs).toHaveLength(1)
  })

  it('an unchanged log is the same state (no re-render); one failed read keeps the last log; a machine gone from the fleet leaves nothing', async () => {
    let status = 200
    const { feed, tick, setMachines } = setup(() => ({ status, body: status === 200 ? { events: [ev('note.created', 'n', 40)] } : null }))
    const heard = vi.fn()
    feed.subscribe(heard)
    await tick()
    const first = feed.get()
    expect(first.get(MINI)?.entries.has('n')).toBe(true)
    const told = heard.mock.calls.length
    await vi.advanceTimersByTimeAsync(HITL_REMOTE_MS)
    await tick()
    expect(feed.get()).toBe(first)
    expect(heard.mock.calls.length).toBe(told)
    for (const failed of [0, 401, 502]) {
      status = failed
      await vi.advanceTimersByTimeAsync(HITL_REMOTE_MS)
      await tick()
      expect(feed.get(), String(failed)).toBe(first)
    }
    // Gone from the fleet's readable machines (offline, too old, refused): dropped at once, asked nothing more.
    setMachines([])
    feed.machinesChanged()
    expect(feed.get().has(MINI)).toBe(false)
  })

  it("every round's book reaches that machine's book, though its artifacts did not change (a look there, a wait dismissed)", async () => {
    const mark = { type: 'hitl.read', entityId: 'n', actor: 'user', timestamp: 40, details: JSON.stringify({ what: 'item', at: 40 }) }
    let marks: unknown[] = []
    const books: [string, readonly unknown[]][] = []
    let round: ((ids: readonly string[]) => void) | null = null
    const feed = createRemoteArtifactFeed({
      call: async (_id, route) => (route === REMOTE_BOOK_ROUTE ? { status: 200, body: { cutoff: 0, rows: marks } } : { status: 200, body: { events: [ev('note.created', 'n', 40)] } }),
      machines: () => [MINI],
      rounds: (cb) => ((round = cb), () => void (round = null)),
      cutoffOf: () => 0,
      onCutoff: () => undefined,
      onBook: (id, rows) => void books.push([id, rows])
    })
    feed.subscribe(() => undefined)
    round!([MINI])
    await vi.advanceTimersByTimeAsync(0)
    const first = feed.get()
    marks = [mark]
    await vi.advanceTimersByTimeAsync(HITL_REMOTE_MS)
    round!([MINI])
    await vi.advanceTimersByTimeAsync(0)
    expect(feed.get()).toBe(first)
    expect(books.at(-1)).toEqual([MINI, [mark]])
  })

  it('a machine newly in a round is read at once, the others keep their pace', async () => {
    const { call, feed, tick, setMachines } = setup(() => ({ status: 200, body: { events: [] } }))
    feed.subscribe(() => undefined)
    await tick()
    setMachines([MINI, ATTIC])
    await tick()
    expect(call.mock.calls.map(([id]) => id)).toEqual([MINI, ATTIC])
  })

  it('stopped (another machine in scope), it drops what it read and asks nothing more', async () => {
    const { call, feed, tick } = setup(() => ({ status: 200, body: { events: [ev('note.created', 'n', 40)] } }))
    feed.subscribe(() => undefined)
    await tick()
    feed.stop()
    expect(feed.get().size).toBe(0)
    await vi.advanceTimersByTimeAsync(HITL_REMOTE_MS * 3)
    await tick()
    expect(call).toHaveBeenCalledTimes(1)
  })
})

describe("the bar's want", () => {
  it('is held while any bar is mounted, and says when that changes', () => {
    const want = createHitlWant()
    const changed = vi.fn()
    want.watch(changed)
    expect(want.now()).toBe(false)
    const a = want.claim()
    const b = want.claim()
    expect(want.now()).toBe(true)
    a()
    a()
    expect(want.now()).toBe(true)
    b()
    expect(want.now()).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
  })
})

// OPENING A REMOTE FACE (owner 2026-11-25): into that machine's own app, straight at the face. Where the
// machine no longer holds it, its own app says so, as it would for one of its own.
describe('opening a remote face from the bar', () => {
  const face = { machineId: MINI, machineName: 'Mac mini', machineOs: null, workspaceId: 'w1', workspaceName: 'w1', name: 'agent a' }
  const desktop = (): void => void ((globalThis as { window?: unknown }).window = { cookrew: {} })
  afterEach(() => void delete (globalThis as { window?: unknown }).window)

  it('on the desktop, an agent: that machine, opened at the agent in the workspace its fleet named', async () => {
    desktop()
    const { remotePlace } = await import('../src/renderer/src/zoom/remote-machine-store')
    const { openRemoteFace } = await import('../src/renderer/src/zoom/remote-open')
    openRemoteFace({ ...face, kind: 'agent', id: 'a' })
    expect(remotePlace.get()).toMatchObject({ machine: { id: MINI, name: 'Mac mini' }, entry: { workspace: 'w1', agent: 'a', item: null, side: 'agents' } })
    remotePlace.leave()
  })

  it('on the desktop, an artifact: that machine, at the artifact in its workspace’s artifacts', async () => {
    desktop()
    const { remotePlace } = await import('../src/renderer/src/zoom/remote-machine-store')
    const { openRemoteFace } = await import('../src/renderer/src/zoom/remote-open')
    openRemoteFace({ ...face, kind: 'item', id: 'n1', name: 'Plan', itemKind: 'note' })
    expect(remotePlace.get().entry).toEqual({ workspace: 'w1', agent: null, item: 'n1', side: 'items', full: false })
    remotePlace.leave()
  })

  it('on the console, the console’s own way there: never a guest a browser cannot draw', async () => {
    // A browser's page: no bridge to a main process, so no <webview> to draw a guest in.
    ;(globalThis as { window?: unknown }).window = {}
    const { remotePlace } = await import('../src/renderer/src/zoom/remote-machine-store')
    const { setMachineOpener } = await import('../src/renderer/src/zoom/machine-opener')
    const { openRemoteFace } = await import('../src/renderer/src/zoom/remote-open')
    const opened = vi.fn()
    setMachineOpener(opened)
    openRemoteFace({ ...face, kind: 'agent', id: 'a' })
    expect(opened).toHaveBeenCalledWith({ machine: { id: MINI, name: 'Mac mini', os: null }, entry: { workspace: 'w1', agent: 'a' } })
    expect(remotePlace.get().machine).toBeNull()
    setMachineOpener(null)
    // A page with no way there (a phone's page of one machine) goes nowhere.
    openRemoteFace({ ...face, kind: 'agent', id: 'a' })
    expect(remotePlace.get().machine).toBeNull()
  })

  it('another machine entered meanwhile is a visit of its own: nothing of the first is carried', async () => {
    desktop()
    const { remotePlace } = await import('../src/renderer/src/zoom/remote-machine-store')
    const { openRemoteFace } = await import('../src/renderer/src/zoom/remote-open')
    openRemoteFace({ ...face, kind: 'agent', id: 'a' })
    remotePlace.enter({ id: ATTIC, name: 'Attic', os: null })
    expect(remotePlace.get()).toMatchObject({ machine: { id: ATTIC }, entry: { workspace: null, agent: null } })
    remotePlace.leave()
  })
})

describe('the source contract', () => {
  const read = (...p: string[]): string => readFileSync(join(__dirname, '../src', ...p), 'utf8')
  it('the page fleet store reads the other machines slowly while the bar wants them', () => {
    expect(read('renderer/src/zoom/use-zoom-fleet.ts')).toContain('remoteBackground: hitlWant')
  })
  it('the bar claims the want while mounted and draws the remote faces read-only', () => {
    const groups = read('renderer/src/zoom/BarGroups.tsx')
    expect(groups).toContain('useRemoteHitl()')
    expect(groups).toMatch(/kind: 'agent', id: [\s\S]{0,40}away: true/)
  })
  it("a face opened on another machine opens that machine's own app at it (machine-opener.ts)", () => {
    expect(read('renderer/src/zoom/remote-open.ts')).toContain('openMachine(')
    expect(read('renderer/src/console/ConsoleMachine.tsx')).toContain('setMachineOpener(')
    expect(read('renderer/src/zoom/ZoomView.tsx')).toContain('<MachineGuestView />')
  })
})

describe('the fleet a machine serves marks a served workspace', () => {
  const input = (meta: WorkspaceMeta): FleetInput => ({
    workspaces: [{ meta, state: { name: meta.name, dir: '/w', dirs: ['/w'], nodes: [], connections: [] } }],
    focusedWorkspaceId: null, live: new Map(), probe: new Map(), ledger: new Map(), tuning: () => null, harnessOf: () => 'shell', memory: new Map(), now: 0
  })
  const meta: WorkspaceMeta = { id: 'w1', name: 'One', dir: '/w', dirs: ['/w'], icon: '' }
  it("served: so another machine's bar leaves it out; otherwise the row is as it always was", () => {
    expect(buildFleet(input({ ...meta, served: true })).workspaces[0].served).toBe(true)
    expect('served' in buildFleet(input(meta)).workspaces[0]).toBe(false)
  })
})
