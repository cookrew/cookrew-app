// The account's machines as one pool (shared/fleet-schedule.ts): which machine takes a new agent,
// and why. Owner 2026-12-25: this machine while it is idle, another idle one when it is busy, a
// sandbox only where the policy says so.
import { describe, expect, it } from 'vitest'
import {
  busyWhy,
  DEFAULT_POLICY,
  egressProviderBase,
  egressRouteAmong,
  loadOf,
  nodeNamed,
  parsePolicy,
  parsePoolSnapshot,
  place,
  scoreNode,
  seatsOf,
  unfitWhy,
  type NodeLoad,
  type ScheduleNode,
  type SchedulePolicy
} from '../src/shared/fleet-schedule'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const C = 'cccccccc-0000-4000-8000-000000000003'

const load = (over: Partial<NodeLoad> = {}): NodeLoad => ({ agents: 2, working: 0, waiting: 0, cpuPercent: 10, memory: 'calm', ...over })
const node = (over: Partial<ScheduleNode> & Pick<ScheduleNode, 'id' | 'name'>): ScheduleNode => ({
  self: false,
  sandbox: false,
  online: true,
  load: load(),
  cpus: 8,
  sameWorkspace: false,
  ...over
})
const here = (over: Partial<ScheduleNode> = {}): ScheduleNode => node({ id: A, name: 'Desk', self: true, ...over })
const mac = (over: Partial<ScheduleNode> = {}): ScheduleNode => node({ id: B, name: 'MacBook', ...over })
const box = (over: Partial<ScheduleNode> = {}): ScheduleNode => node({ id: C, name: 'Box', sandbox: true, ...over })
const policy = (over: Partial<SchedulePolicy> = {}): SchedulePolicy => ({ ...DEFAULT_POLICY, ...over })
const busy = load({ working: 4, cpuPercent: 60 })

const chosen = (nodes: ScheduleNode[], p: SchedulePolicy = policy(), ask?: Parameters<typeof place>[2]) => {
  const placed = place(nodes, p, ask)
  if (!placed.ok) throw new Error(placed.why)
  return placed
}

describe('a machine is busy', () => {
  it('at half its CPUs in working agents, from 2 to 8, unless the policy gives a number', () => {
    expect(seatsOf({ cpus: 8 }, policy())).toBe(4)
    expect(seatsOf({ cpus: 2 }, policy())).toBe(2)
    expect(seatsOf({ cpus: 64 }, policy())).toBe(8)
    expect(seatsOf({ cpus: null }, policy())).toBe(4)
    expect(seatsOf({ cpus: 64 }, policy({ busyAgents: 3 }))).toBe(3)
  })

  it('by its working agents, its CPU or its memory; an agent waiting on a person spends no seat', () => {
    expect(busyWhy(here({ load: load({ working: 3, waiting: 6 }) }), policy())).toBeNull()
    expect(busyWhy(here({ load: load({ working: 4 }) }), policy())).toBe('4 of 4 agents working')
    expect(busyWhy(here({ load: load({ cpuPercent: 91 }) }), policy())).toBe('CPU 91%')
    expect(busyWhy(here({ load: load({ memory: 'hot' }) }), policy())).toBe('memory is out')
    // Tight memory is a true reading that can last hours (shared/machine-gauges.ts): it lowers the score, it is not busy.
    expect(busyWhy(here({ load: load({ memory: 'warn' }) }), policy())).toBeNull()
  })

  it('scores a freer machine higher, and a gauge nobody could read as half', () => {
    expect(scoreNode(here({ load: load({ working: 0, cpuPercent: 0 }) }), policy())).toBe(100)
    expect(scoreNode(here({ load: load({ working: 4, cpuPercent: 100, memory: 'hot' }) }), policy())).toBe(0)
    expect(scoreNode(here({ load: load({ working: 2, cpuPercent: null, memory: null }) }), policy())).toBe(50)
  })
})

describe('where a new agent goes', () => {
  it('stays on this machine while it is idle, whatever the others hold', () => {
    const placed = chosen([here({ load: load({ working: 3, cpuPercent: 70 }) }), mac({ load: load({ working: 0, cpuPercent: 1 }) })])
    expect(placed.node.id).toBe(A)
    expect(placed.why).toBe('this machine is idle')
  })

  it('goes to another idle machine when this one is busy, and says why', () => {
    const placed = chosen([here({ load: busy }), mac()])
    expect(placed.node.id).toBe(B)
    expect(placed.why).toBe('this machine is busy (4 of 4 agents working); MacBook is idle')
  })

  it('takes the idle machine holding the asker’s workspace before a freer one that does not', () => {
    const other = node({ id: C, name: 'Server', load: load({ cpuPercent: 0 }) })
    const placed = chosen([here({ load: busy }), mac({ sameWorkspace: true, load: load({ cpuPercent: 40 }) }), other])
    expect(placed.node.id).toBe(B)
  })

  it('takes the least loaded when every machine is busy, and this machine on a tie', () => {
    const lighter = chosen([here({ load: busy }), mac({ load: load({ working: 4, cpuPercent: 20 }) })])
    expect(lighter.node.id).toBe(B)
    expect(lighter.why).toBe('every machine is busy; MacBook is the least loaded (4 of 4 agents working)')
    expect(chosen([here({ load: busy }), mac({ load: busy })]).node.id).toBe(A)
  })

  it('never takes a machine that is offline, unread or cordoned', () => {
    const p = policy({ cordoned: [B] })
    const placed = chosen([here({ load: busy }), mac(), node({ id: C, name: 'Old', online: false, load: null })], p)
    expect(placed.node.id).toBe(A)
    expect(placed.unfit.map((one) => `${one.node.name}: ${one.why}`)).toEqual(['MacBook: cordoned', 'Old: offline'])
    expect(unfitWhy(mac({ load: null }), policy())).toBe('its agents could not be read')
  })

  it('goes where it is asked by name, cordon or not, and is refused onto a machine that cannot take it', () => {
    const p = policy({ cordoned: [B] })
    const placed = chosen([here(), mac({ load: busy })], p, { kind: 'machine', id: B })
    expect(placed.node.id).toBe(B)
    expect(placed.why).toBe('asked for by name; it is busy (4 of 4 agents working)')
    expect(place([here(), mac({ online: false, load: null })], p, { kind: 'machine', id: B })).toMatchObject({ ok: false, why: 'MacBook cannot take it: offline.' })
    expect(place([here()], p, { kind: 'machine', id: C })).toMatchObject({ ok: false })
  })

  it('keeps everything here when placement is local, as before the pool', () => {
    const placed = chosen([here({ load: busy }), mac()], policy({ placement: 'local' }))
    expect(placed.node.id).toBe(A)
    expect(placed.why).toBe('placement is local; it is busy (4 of 4 agents working)')
  })

  it('says why no machine can take it', () => {
    const placed = place([here(), mac()], policy({ sandbox: 'only' }))
    expect(placed).toMatchObject({ ok: false })
    expect(placed.ok ? '' : placed.why).toBe(
      'None of the 2 machines of this account can take it (Desk: not a sandbox, and the policy takes only sandboxes; MacBook: not a sandbox, and the policy takes only sandboxes).'
    )
  })
})

describe('a sandbox in the pool', () => {
  const nodes = (): ScheduleNode[] => [here({ load: busy }), mac(), box({ load: load({ cpuPercent: 0 }) })]

  it('takes nothing by default', () => {
    const placed = chosen(nodes())
    expect(placed.node.id).toBe(B)
    expect(placed.unfit[0]).toMatchObject({ why: 'a sandbox, and the policy takes none' })
  })

  it('fallback: only when no computer is idle', () => {
    expect(chosen(nodes(), policy({ sandbox: 'fallback' })).node.id).toBe(B)
    expect(chosen([here({ load: busy }), mac({ load: busy }), box()], policy({ sandbox: 'fallback' })).node.id).toBe(C)
  })

  it('prefer: an idle sandbox ahead of this machine, this machine when the sandbox is busy', () => {
    const p = policy({ sandbox: 'prefer' })
    const placed = chosen([here(), mac(), box()], p)
    expect(placed.node.id).toBe(C)
    expect(placed.why).toBe('Box is an idle sandbox, and the policy prefers sandboxes')
    expect(chosen([here(), mac(), box({ load: busy })], p).node.id).toBe(A)
  })

  it('only: nothing but a sandbox', () => {
    const placed = chosen([here(), mac(), box()], policy({ sandbox: 'only' }))
    expect(placed.node.id).toBe(C)
    expect(placed.why).toBe('this machine takes nothing (not a sandbox, and the policy takes only sandboxes); Box is idle')
  })
})

describe('the egress', () => {
  it('filters a machine that cannot send its model calls out through it', () => {
    const cannot = { ok: false, why: 'its gateway does not reach claude/opus on MacBook' } as const
    const placed = chosen([here({ load: busy, egress: cannot }), mac({ egress: { ok: true, route: 'claude/opus' } })])
    expect(placed.node.id).toBe(B)
    expect(place([here({ egress: cannot })], policy(), { kind: 'here' })).toMatchObject({ ok: false, why: 'This machine cannot take it: its gateway does not reach claude/opus on MacBook.' })
  })

  it('names another machine’s Magpie as that machine’s gateway does', () => {
    expect(egressProviderBase('MacBook Pro · Studio-12')).toBe('macbook-pro-studio-12')
    expect(egressProviderBase('group')).toBe('group-computer')
    const catalog = ['claude/claude-opus-5-5', 'macbook-pro/claude/claude-opus-5-5', 'macbook-pro/group/smart']
    expect(egressRouteAmong(catalog, 'MacBook Pro', 'claude/claude-opus-5-5')).toBe('macbook-pro/claude/claude-opus-5-5')
    expect(egressRouteAmong(catalog, 'MacBook Pro', 'claude/claude-haiku-5-5')).toBeNull()
    // A second machine of one name got `-2` there: taken when it is the only one, never guessed between two.
    expect(egressRouteAmong(['macbook-pro-2/claude/x'], 'MacBook Pro', 'claude/x')).toBe('macbook-pro-2/claude/x')
    expect(egressRouteAmong(['macbook-pro-2/claude/x', 'macbook-pro-3/claude/x'], 'MacBook Pro', 'claude/x')).toBeNull()
  })
})

describe('a policy as it was saved', () => {
  it('is the default where a field cannot be read', () => {
    expect(parsePolicy(null)).toEqual(DEFAULT_POLICY)
    expect(parsePolicy({ placement: 'everywhere', busyAgents: 0, busyCpu: 500, sandbox: 'yes', cordoned: ['x', B, B.toUpperCase()], egress: { machineId: 'nope' } })).toEqual({
      ...DEFAULT_POLICY,
      cordoned: [B]
    })
  })

  it('keeps what it can read', () => {
    const saved = { placement: 'local', busyAgents: 6, busyCpu: 70, sandbox: 'fallback', cordoned: [C], egress: { machineId: B.toUpperCase(), model: 'claude/claude-opus-5-5' } }
    expect(parsePolicy(saved)).toEqual({ ...saved, egress: { machineId: B, model: 'claude/claude-opus-5-5' } })
    expect(parsePolicy({ egress: { machineId: B, model: 'rm -rf /' } }).egress).toEqual({ machineId: B, model: null })
  })
})

describe('a machine by the name a person types', () => {
  const nodes = [here(), mac(), node({ id: C, name: 'Mac mini' })]

  it('is found by its name in any case, its id, or the start of either when one fits', () => {
    expect(nodeNamed(nodes, 'macbook').id).toBe(B)
    expect(nodeNamed(nodes, 'de').id).toBe(A)
    expect(nodeNamed(nodes, C.slice(0, 8)).id).toBe(C)
  })

  it('is refused when more than one fits, or none', () => {
    expect(() => nodeNamed(nodes, 'mac')).toThrow(/fits more than one machine: MacBook \(bbbbbbbb\), Mac mini \(cccccccc\)/)
    expect(() => nodeNamed(nodes, 'server')).toThrow('No machine of this account is called "server". Machines: Desk, MacBook, Mac mini.')
  })
})

describe('what a machine says about itself', () => {
  const snapshot = {
    v: 1,
    machine: { name: 'MacBook', appVersion: '0.8.299', profile: { cpus: 10 } },
    workspaces: [
      { id: 'w1', name: 'Home', state: 'focused', agents: [{ id: 't1', name: 'Finch', phase: 'thinking', harness: 'claude', task: 'the tests' }, { id: 't2', name: 'Wren', phase: 'waiting', harness: 'codex', task: null }] },
      { id: 'w2', name: 'Shop', state: 'background', served: true, agents: [{ id: 't3', name: 'Lark', phase: 'idle' }, { id: 'bad id!', name: 'x' }, 'nonsense'] },
      null
    ]
  }

  it('is cut to its agents, checked field by field', () => {
    const read = parsePoolSnapshot(snapshot)
    expect(read?.cpus).toBe(10)
    expect(read?.workspaces).toEqual([{ id: 'w1', name: 'Home', focused: true, served: false }, { id: 'w2', name: 'Shop', focused: false, served: true }])
    expect(read?.agents.map((agent) => `${agent.workspaceName}/${agent.name}:${agent.phase}:${agent.harness}`)).toEqual(['Home/Finch:thinking:claude', 'Home/Wren:waiting:codex', 'Shop/Lark:idle:other'])
    expect(parsePoolSnapshot({ error: 'Unauthorized' })).toBeNull()
  })

  it('becomes its load, with its gauges or without', () => {
    const read = parsePoolSnapshot(snapshot)
    if (!read) throw new Error('not read')
    const gauges = { at: 1, cpuPercent: 42, memory: { usedBytes: 95, totalBytes: 100, swapUsedBytes: 0, kernelLevel: null }, disk: null, gpuPercent: null }
    expect(loadOf(read, gauges)).toEqual({ agents: 3, working: 1, waiting: 1, cpuPercent: 42, memory: 'warn' })
    expect(loadOf(read, null)).toEqual({ agents: 3, working: 1, waiting: 1, cpuPercent: null, memory: null })
  })
})
