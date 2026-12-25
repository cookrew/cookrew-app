// `cookrew fleet`, and recruit and ask across the account's machines (main/fleet-schedule/): the
// pool read off a second machine and a sandbox that answer as a real one's API does, the calls that
// may leave this machine, and what the caller is told.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_POLICY, egressProviderBase, type SchedulePolicy } from '../src/shared/fleet-schedule'
import { providerIdFor } from '../src/main/magpie-remote/remotes'
import type { CliRequest } from '../src/shared/model'
import type { AccountMachine, AccountMachines } from '../src/shared/zoom-fleet'
import { parseCatalog, scheduleCall, type CallAnswer, type RemoteCall } from '../src/main/fleet-schedule/remote'
import { createFleetSchedule, type FleetCaller } from '../src/main/fleet-schedule/schedule'
import { createPlacedStore, createPolicyStore, PLACED_FILE, SCHEDULE_FILE } from '../src/main/fleet-schedule/stores'

const DESK = 'aaaaaaaa-0000-4000-8000-000000000001'
const MAC = 'bbbbbbbb-0000-4000-8000-000000000002'
const BOX = 'cccccccc-0000-4000-8000-000000000003'

const agent = (id: string, name: string, phase = 'idle') => ({ id, name, phase, harness: 'claude', task: null })
const fleet = (name: string, cpus: number, agents: ReturnType<typeof agent>[], workspace = 'Home') => ({
  v: 1,
  machine: { name, appVersion: '0.8.299', profile: { cpus } },
  workspaces: [{ id: 'w1', name: workspace, state: 'focused', agents }]
})
const gauges = (cpuPercent: number) => ({ at: 1, cpuPercent, memory: { usedBytes: 40, totalBytes: 100, swapUsedBytes: 0, kernelLevel: null }, disk: null, gpuPercent: null })
const machine = (id: string, name: string, over: Partial<AccountMachine> = {}): AccountMachine => ({
  id,
  name,
  online: true,
  lastSeenAt: 1,
  appVersion: '0.8.299',
  profile: null,
  workspaces: [],
  current: false,
  ...over
})

const request = (args: string[], flags: Record<string, string | boolean> = {}): CliRequest => ({ id: 'r', cmd: 'fleet', terminalId: 't-me', args, flags })
const finch: FleetCaller = { cardId: 't-me', name: 'Finch', workspaceName: 'Home' }

/** Another machine as its API answers its owner (mobile-api.ts): the routes the pool calls, and a record of each. */
function remoteMachine(models: string[], defaultModel: string | null = null) {
  const made: Record<string, unknown>[] = []
  const dispatched: { agentId: string; text: string }[] = []
  let dispatches: Record<string, { state: string; agentName: string; turnIndex?: number; error?: string }> = {}
  const replies: Record<string, string> = {}
  const routes: Record<string, string> = {}
  const answer = (method: string, route: string, body?: Record<string, unknown>): CallAnswer => {
    if (method === 'GET' && route === 'api/route?route=2') return { status: 200, body: { status: 'online', models: models.map((id) => ({ id })), defaultModel } }
    if (method === 'POST' && route === 'api/terminals') {
      made.push(body ?? {})
      const id = `new-${made.length}`
      const tune = body?.tune as { model?: string } | undefined
      routes[id] = tune?.model !== undefined && models.includes(tune.model) ? tune.model : 'direct'
      return { status: 200, body: { id, name: body?.name, kind: 'terminal' } }
    }
    const cardRoute = /^api\/terminal\/([^/]+)\/route$/.exec(route)
    if (method === 'GET' && cardRoute) return { status: 200, body: { route: routes[cardRoute[1]] ?? 'direct', effective: null } }
    const dispatch = /^api\/agents\/([^/]+)\/dispatch$/.exec(route)
    if (method === 'POST' && dispatch) {
      if (dispatch[1] === 'busy-1') return { status: 409, body: { error: 'agent busy' } }
      dispatched.push({ agentId: dispatch[1], text: String(body?.text) })
      const dispatchId = `d-${dispatched.length}`
      // A test may have settled how it ends before it was sent.
      dispatches[dispatchId] ??= { state: 'running', agentName: 'Wren' }
      return { status: 202, body: { dispatchId } }
    }
    const lookup = /^api\/dispatches\/([^/]+)$/.exec(route)
    if (method === 'GET' && lookup) return dispatches[lookup[1]] ? { status: 200, body: dispatches[lookup[1]] } : { status: 404, body: { error: 'no such dispatch' } }
    const turns = /^api\/terminal\/([^/]+)\/turns\?aroundIndex=(\d+)&limit=1$/.exec(route)
    if (method === 'GET' && turns) {
      const reply = replies[`${turns[1]}:${turns[2]}`]
      return { status: 200, body: { turns: reply === undefined ? [] : [{ index: Number(turns[2]), prompt: 'p', reply }], total: 1, offset: 0 } }
    }
    return { status: 404, body: { error: 'not found' } }
  }
  return {
    answer,
    made,
    dispatched,
    finish: (dispatchId: string, agentId: string, turnIndex: number, reply: string) => {
      dispatches = { ...dispatches, [dispatchId]: { state: 'done', agentName: 'Wren', turnIndex } }
      replies[`${agentId}:${turnIndex}`] = reply
    },
    fail: (dispatchId: string, error: string) => {
      dispatches = { ...dispatches, [dispatchId]: { state: 'failed', agentName: 'Wren', error } }
    }
  }
}

interface World {
  /** This machine's agents in a turn. */
  working?: number
  cpu?: number
  macAgents?: ReturnType<typeof agent>[]
  macOnline?: boolean
  sandbox?: boolean
  signedIn?: boolean
  policy?: Partial<SchedulePolicy>
  macModels?: string[]
  macDefault?: string | null
  ownModels?: string[]
}

function setup(world: World = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'cookrew-fleet-'))
  const policy = createPolicyStore(path.join(home, SCHEDULE_FILE))
  if (world.policy) policy.write({ ...DEFAULT_POLICY, ...world.policy })
  const placed = createPlacedStore(path.join(home, PLACED_FILE))
  const mac = remoteMachine(world.macModels ?? ['claude/claude-opus-5-5'], world.macDefault ?? null)
  const box = remoteMachine(['macbook/claude/claude-opus-5-5'])
  const calls: string[] = []
  const reads: string[] = []
  const told: { cardId: string; key: string; text: string }[] = []
  let clock = 0
  const own = Array.from({ length: 5 }, (_, i) => agent(`t${i}`, `Local ${i}`, i < (world.working ?? 0) ? 'thinking' : 'idle'))
  const macAgents = world.macAgents ?? [agent('wren-1', 'Wren'), agent('busy-1', 'Heron', 'thinking')]
  const call: RemoteCall = async (machineId, method, route, body) => {
    calls.push(`${method} ${machineId.slice(0, 3)} ${route}`)
    if (!scheduleCall(method, route)) throw new Error(`not a call the pool may make: ${method} ${route}`)
    return machineId === MAC ? mac.answer(method, route, body) : machineId === BOX ? box.answer(method, route, body) : { status: 0, body: null }
  }
  const machines = vi.fn(
    async (): Promise<AccountMachines> =>
      world.signedIn === false
        ? { ok: false, reason: 'signed-out' }
        : {
            ok: true,
            machines: [
              machine(DESK, 'Desk', { current: true }),
              machine(MAC, 'MacBook', { online: world.macOnline !== false }),
              ...(world.sandbox ? [machine(BOX, 'Box', { sandbox: { by: DESK, at: 1 } })] : [])
            ]
          }
  )
  const schedule = createFleetSchedule({
    policy,
    placed,
    self: () => ({ id: world.signedIn === false ? null : DESK, name: 'Desk', cpus: 8 }),
    snapshot: () => fleet('Desk', 8, own),
    gauges: async () => gauges(world.cpu ?? 12),
    machines,
    read: async (machineId, route) => {
      reads.push(`${machineId.slice(0, 3)} ${route}`)
      if (machineId === MAC) return route === 'api/fleet' ? fleet('MacBook', 10, macAgents) : gauges(20)
      if (machineId === BOX) return route === 'api/fleet' ? fleet('Box', 4, [], 'main') : gauges(1)
      return null
    },
    call,
    catalog: () => ({ models: world.ownModels ?? ['claude/claude-sonnet-5-5', 'macbook/claude/claude-opus-5-5'], defaultModel: null }),
    tell: (cardId, key, text) => {
      told.push({ cardId, key, text })
      return true
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    pollMs: 1_000,
    waitMs: 5_000,
    reportMs: 5_000
  })
  return { schedule, policy, placed, mac, box, calls, reads, told, machines, home }
}

describe('cookrew fleet', () => {
  it('shows every machine as the pool sees it, and where a new agent would go', async () => {
    const { schedule } = setup({ sandbox: true })
    expect(await schedule.cmd(request([]), finch)).toBe(
      [
        "The account's machines, as one pool (3):",
        '* Desk (this machine) — idle · 0 of 4 agents working, CPU 12% · score 96',
        '  MacBook — idle · 1 of 5 agents working, CPU 20% · score 84',
        '  Box (sandbox) — takes nothing: a sandbox, and the policy takes none',
        'A new agent goes to: this machine (this machine is idle).',
        'Policy: placement auto · busy at half its CPUs in working agents (2 to 8) or CPU 85% · sandbox never · egress none (each machine its own models)'
      ].join('\n')
    )
  })

  it('shows placement local as this machine and no other, cordon or not', async () => {
    const { schedule } = setup({ policy: { placement: 'local', cordoned: [DESK] } })
    const said = await schedule.cmd(request([]), finch)
    expect(said).toContain('* Desk (this machine) — idle · 0 of 4 agents working, CPU 12% · score 96')
    expect(said).toContain('  MacBook — takes nothing: placement is local')
    expect(said).toContain('A new agent goes to: this machine (placement is local).')
  })

  it('says so when nobody is signed in and the pool is this machine alone', async () => {
    const { schedule } = setup({ signedIn: false })
    const said = await schedule.cmd(request([]), finch)
    expect(said).toContain("The account's machines, as one pool (1):")
    expect(said).toContain('Only this machine: nobody is signed in on this machine (cookrew login), so its other machines are not known.')
  })

  it('lists every agent on every machine', async () => {
    const { schedule } = setup({ working: 1 })
    const said = await schedule.cmd(request(['agents']), finch)
    expect(said).toContain('Desk (this machine):\n  Home\n    - "Local 0" (claude) thinking')
    expect(said).toContain('MacBook:\n  Home\n    - "Wren" (claude) idle\n    - "Heron" (claude) thinking')
  })

  it('saves the policy a setting at a time, and refuses a value it does not know', async () => {
    const { schedule, policy, home } = setup()
    await schedule.cmd(request(['policy', 'set', 'sandbox', 'fallback']), finch)
    await schedule.cmd(request(['policy', 'set', 'busy-agents', '3']), finch)
    await schedule.cmd(request(['policy', 'set', 'busy-cpu', '70']), finch)
    expect(policy.read()).toMatchObject({ sandbox: 'fallback', busyAgents: 3, busyCpu: 70, placement: 'auto' })
    expect(JSON.parse(readFileSync(path.join(home, SCHEDULE_FILE), 'utf8'))).toMatchObject({ sandbox: 'fallback' })
    await expect(schedule.cmd(request(['policy', 'set', 'sandbox', 'always']), finch)).rejects.toThrow('sandbox is one of: never, fallback, prefer, only.')
    await expect(schedule.cmd(request(['policy', 'set', 'colour', 'red']), finch)).rejects.toThrow(/No policy setting is called "colour"/)
    await schedule.cmd(request(['policy', 'set', 'busy-agents', 'auto']), finch)
    expect(policy.read().busyAgents).toBeNull()
  })

  it('cordons a machine by name and lets it again', async () => {
    const { schedule, policy } = setup({ working: 4 })
    expect(await schedule.cmd(request(['cordon', 'mac']), finch)).toMatch(/^MacBook is cordoned/)
    expect(policy.read().cordoned).toEqual([MAC])
    expect(await schedule.cmd(request([]), finch)).toContain('  MacBook — takes nothing: cordoned')
    await schedule.cmd(request(['uncordon', 'MacBook']), finch)
    expect(policy.read().cordoned).toEqual([])
  })
})

describe('cookrew recruit, placed', () => {
  it('stays here while this machine is idle, without a word to any other machine', async () => {
    const { schedule, machines, reads, calls } = setup()
    expect(await schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })).toEqual({ where: 'here', route: null, why: 'this machine is idle', news: false })
    expect(machines).not.toHaveBeenCalled()
    expect(reads).toEqual([])
    expect(calls).toEqual([])
  })

  it('goes to another idle machine when this one is busy, and is made there with its signed prompt', async () => {
    const { schedule, mac, placed } = setup({ working: 4 })
    const where = await schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })
    if (where.where !== 'there') throw new Error('not placed elsewhere')
    expect(where.machine.node.name).toBe('MacBook')
    expect(where.why).toBe('this machine is busy (4 of 4 agents working); MacBook is idle')
    const said = await schedule.recruitThere({ ...where, name: 'Fix the tests', autoName: true, preset: 'Claude Code', prompt: 'fix the tests', caller: finch })
    expect(mac.made).toEqual([{ name: 'Fix the tests', preset: 'Claude Code', autoName: true, prompt: '[from: Finch on Desk] fix the tests' }])
    expect(said).toContain('Recruited "Fix the tests" (Claude Code) on MacBook, in its workspace "Home": this machine is busy (4 of 4 agents working); MacBook is idle.')
    expect(said).toContain('cookrew ask "Fix the tests" "…" --on "MacBook"')
    expect(placed.list()).toMatchObject([{ agentId: 'new-1', machineId: MAC, machineName: 'MacBook', name: 'Fix the tests', by: 't-me' }])
    expect(schedule.placedBy('t-me')).toHaveLength(1)
    expect(schedule.placedBy('someone-else')).toHaveLength(0)
  })

  it('stays here, busy or not, when it needs something of this machine or is asked to', async () => {
    const { schedule } = setup({ working: 4 })
    expect(await schedule.placeRecruit({ on: undefined, localOnly: '--dir names a folder of this machine', caller: finch })).toMatchObject({ where: 'here' })
    expect(await schedule.placeRecruit({ on: 'here', localOnly: null, caller: finch })).toMatchObject({ where: 'here', news: false, why: 'asked for by name; it is busy (4 of 4 agents working)' })
    await expect(schedule.placeRecruit({ on: 'MacBook', localOnly: '--dir names a folder of this machine', caller: finch })).rejects.toThrow(
      '--dir names a folder of this machine, so this agent can only be made on this machine: leave out --on. Nothing was created.'
    )
  })

  it('goes to the machine --on names, and is refused onto one that is offline or unknown', async () => {
    expect(await setup().schedule.placeRecruit({ on: 'macbook', localOnly: null, caller: finch })).toMatchObject({ where: 'there', why: 'asked for by name' })
    await expect(setup({ macOnline: false }).schedule.placeRecruit({ on: 'MacBook', localOnly: null, caller: finch })).rejects.toThrow('MacBook cannot take it: offline. Nothing was created. See: cookrew fleet')
    await expect(setup().schedule.placeRecruit({ on: 'Server', localOnly: null, caller: finch })).rejects.toThrow('No machine of this account is called "Server". Machines: Desk, MacBook.')
  })

  it('takes a sandbox only where the policy says so', async () => {
    const busyEverywhere = { working: 4, sandbox: true, macAgents: Array.from({ length: 5 }, (_, i) => agent(`m${i}`, `M${i}`, 'thinking')) }
    expect(await setup(busyEverywhere).schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })).toMatchObject({ where: 'here', news: true, why: 'every machine is busy; this machine is the least loaded (4 of 4 agents working)' })
    const fallback = await setup({ ...busyEverywhere, policy: { sandbox: 'fallback' } }).schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })
    expect(fallback).toMatchObject({ where: 'there', why: 'this machine is busy (4 of 4 agents working); Box is idle' })
    const prefer = await setup({ sandbox: true, policy: { sandbox: 'prefer' } }).schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })
    expect(prefer).toMatchObject({ where: 'there', why: 'Box is an idle sandbox, and the policy prefers sandboxes' })
  })

  it('keeps everything here when placement is local', async () => {
    const { schedule, machines } = setup({ working: 4, policy: { placement: 'local' } })
    expect(await schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })).toMatchObject({ where: 'here' })
    expect(machines).not.toHaveBeenCalled()
  })
})

describe('the egress: one machine every placed agent’s model calls leave through', () => {
  it('is set by a machine’s name and a model that machine lists, and shows which machines can use it', async () => {
    const { schedule, policy } = setup({ sandbox: true })
    const said = await schedule.cmd(request(['egress', 'MacBook', 'claude/claude-opus-5-5']), finch)
    expect(policy.read().egress).toEqual({ machineId: MAC, model: 'claude/claude-opus-5-5' })
    expect(said).toBe(
      [
        'Egress: every agent the pool places sends its model calls out through MacBook (claude/claude-opus-5-5).',
        '  Desk (this machine) — by macbook/claude/claude-opus-5-5',
        '  MacBook — by claude/claude-opus-5-5',
        '  Box — by macbook/claude/claude-opus-5-5',
        'A machine that cannot is left out of the pool while the egress is set. Turn it off: cookrew fleet egress off'
      ].join('\n')
    )
    await expect(schedule.cmd(request(['egress', 'MacBook', 'claude/nope']), finch)).rejects.toThrow(/MacBook lists no model claude\/nope\. Nothing was changed/)
    expect(await schedule.cmd(request(['egress', 'off']), finch)).toMatch(/^Egress is off/)
    expect(policy.read().egress).toBeNull()
  })

  it('gives an agent made here the route to the egress machine, and one made there its own id', async () => {
    const egress = { machineId: MAC, model: 'claude/claude-opus-5-5' }
    expect(await setup({ policy: { egress } }).schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })).toEqual({ where: 'here', route: 'macbook/claude/claude-opus-5-5', why: 'this machine is idle', news: false })
    const { schedule, mac } = setup({ working: 4, policy: { egress } })
    const where = await schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })
    if (where.where !== 'there') throw new Error('not placed elsewhere')
    expect(where.route).toBe('claude/claude-opus-5-5')
    const said = await schedule.recruitThere({ ...where, name: 'Wren 2', autoName: false, preset: 'Claude Code', prompt: '', caller: finch })
    expect(mac.made[0]).toMatchObject({ tune: { model: 'claude/claude-opus-5-5' } })
    expect(said).toContain('Models: claude/claude-opus-5-5 (the egress).')
  })

  it('leaves out a machine whose gateway cannot reach it, and refuses rather than spend another door', async () => {
    const egress = { machineId: MAC, model: 'claude/claude-opus-5-5' }
    const { schedule } = setup({ policy: { egress }, ownModels: ['claude/claude-sonnet-5-5'] })
    const where = await schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })
    expect(where).toMatchObject({ where: 'there', why: expect.stringContaining('this machine takes nothing (its gateway does not reach claude/claude-opus-5-5 on MacBook') })
    await expect(schedule.placeRecruit({ on: 'here', localOnly: null, caller: finch })).rejects.toThrow(/This machine cannot take it: its gateway does not reach claude\/claude-opus-5-5 on MacBook/)
  })

  it('says so, loudly, when the machine gave the new agent another route than the egress', async () => {
    const { schedule, mac } = setup({ working: 4 })
    const where = await schedule.placeRecruit({ on: 'MacBook', localOnly: null, caller: finch })
    if (where.where !== 'there') throw new Error('not placed elsewhere')
    // A model that machine's gateway dropped between the reading and the making.
    const said = await schedule.recruitThere({ ...where, route: 'claude/gone', name: 'Wren 2', autoName: false, preset: 'Claude Code', prompt: '', caller: finch })
    expect(mac.made).toHaveLength(1)
    expect(said).toContain('ITS MODELS DO NOT GO THROUGH THE EGRESS: it was asked onto claude/gone and is on direct.')
  })
})

describe('cookrew ask, across machines', () => {
  it('finds an agent of another machine by its name, on the machine named or on any', async () => {
    const { schedule } = setup()
    const wren = { machineId: MAC, machineName: 'MacBook', agentId: 'wren-1', agentName: 'Wren' }
    expect(await schedule.findAgent({ name: 'wren', on: 'MacBook', caller: finch })).toEqual(wren)
    expect(await schedule.findAgent({ name: 'Wren', on: undefined, caller: finch })).toEqual(wren)
    expect(await schedule.findAgent({ name: 'wren-1', on: undefined, caller: finch })).toEqual(wren)
    expect(await schedule.findAgent({ name: 'Nobody', on: undefined, caller: finch })).toBeNull()
    await expect(schedule.findAgent({ name: 'Nobody', on: 'MacBook', caller: finch })).rejects.toThrow('No agent on MacBook is called "Nobody". Its agents: "Wren", "Heron". Nothing was sent.')
  })

  it('finds an agent it placed by the name it was told, after that machine named it better', async () => {
    const { schedule, placed } = setup({ macAgents: [agent('new-1', 'Test fixer'), agent('wren-1', 'Wren')] })
    placed.add({ agentId: 'new-1', machineId: MAC, machineName: 'MacBook', name: 'Fix the tests', by: 't-me', at: 1 })
    expect(await schedule.findAgent({ name: 'Fix the tests', on: undefined, caller: finch })).toMatchObject({ agentId: 'new-1', agentName: 'Test fixer' })
    // Another card's recruit is not this one's to find by a name only its recruiter was told.
    expect(await schedule.findAgent({ name: 'Fix the tests', on: undefined, caller: { ...finch, cardId: 't-other' } })).toBeNull()
  })

  it('refuses a name two machines have, naming both', async () => {
    const { schedule } = setup({ sandbox: true, policy: { sandbox: 'fallback' } })
    // The sandbox's own fleet is empty here; the second Wren is on the MacBook itself.
    const twice = setup({ macAgents: [agent('wren-1', 'Wren'), agent('wren-2', 'Wren')] })
    await expect(twice.schedule.findAgent({ name: 'Wren', on: undefined, caller: finch })).rejects.toThrow(/More than one agent is "Wren" on your other machines: "Wren" on MacBook \(wren-1\), "Wren" on MacBook \(wren-2\)/)
    expect(await schedule.findAgent({ name: 'Wren', on: undefined, caller: finch })).toMatchObject({ agentId: 'wren-1' })
  })

  it('sends the words signed with the sender’s machine, waits, and answers the reply', async () => {
    const { schedule, mac } = setup()
    const target = await schedule.findAgent({ name: 'Wren', on: 'MacBook', caller: finch })
    if (!target) throw new Error('not found')
    const asked = schedule.ask({ target, text: 'how are the tests?', wait: true, report: false, caller: finch })
    await vi.waitFor(() => expect(mac.dispatched).toHaveLength(1))
    mac.finish('d-1', 'wren-1', 7, 'All green.')
    expect(await asked).toBe('All green.')
    expect(mac.dispatched).toEqual([{ agentId: 'wren-1', text: '[from: Finch on Desk] how are the tests?' }])
  })

  it('hands back the dispatch id when it does not wait, and `cookrew dispatch` reads it on that machine', async () => {
    const { schedule, mac } = setup()
    const target = await schedule.findAgent({ name: 'Wren', on: 'MacBook', caller: finch })
    if (!target) throw new Error('not found')
    expect(await schedule.ask({ target, text: 'go', wait: false, report: false, caller: finch })).toBe('d-1\n(started on MacBook — await it with: cookrew dispatch d-1)')
    expect(await schedule.dispatch('d-1')).toBe('Wren on MacBook: running')
    mac.finish('d-1', 'wren-1', 3, 'Done: 12 files.')
    expect(await schedule.dispatch('d-1')).toBe('Wren on MacBook: done · turn 3\nDone: 12 files.')
    expect(await schedule.dispatch('d-unknown')).toBeNull()
  })

  it('tells the asker when it ends, once, when asked to report', async () => {
    const { schedule, mac, told } = setup()
    const target = await schedule.findAgent({ name: 'Wren', on: 'MacBook', caller: finch })
    if (!target) throw new Error('not found')
    mac.finish('d-1', 'wren-1', 2, 'Shipped.')
    const said = await schedule.ask({ target, text: 'ship it', wait: false, report: true, caller: finch })
    expect(said).toContain('you get a message when it ends')
    await vi.waitFor(() => expect(told).toHaveLength(1))
    expect(told[0]).toEqual({ cardId: 't-me', key: 'fleet:d-1', text: 'You asked to be told: "Wren" on MacBook (dispatch d-1) has answered:\nShipped.' })
    await expect(schedule.ask({ target, text: 'x', wait: false, report: true, caller: { ...finch, cardId: null } })).rejects.toThrow(/--report tells the agent that asked/)
  })

  it('says a failed ask failed, and a refused one was not sent', async () => {
    const { schedule, mac } = setup()
    const target = await schedule.findAgent({ name: 'Wren', on: 'MacBook', caller: finch })
    if (!target) throw new Error('not found')
    const asked = schedule.ask({ target, text: 'go', wait: true, report: false, caller: finch })
    await vi.waitFor(() => expect(mac.dispatched).toHaveLength(1))
    mac.fail('d-1', 'the agent stopped')
    await expect(asked).rejects.toThrow('Your ask to "Wren" on MacBook failed: the agent stopped.')
    const heron = await schedule.findAgent({ name: 'Heron', on: 'MacBook', caller: finch })
    if (!heron) throw new Error('not found')
    await expect(schedule.ask({ target: heron, text: 'go', wait: true, report: false, caller: finch })).rejects.toThrow('"Heron" on MacBook did not take it: agent busy. Nothing was sent.')
  })

  it('hands back the dispatch id when the agent is still working past the wait', async () => {
    const { schedule } = setup()
    const target = await schedule.findAgent({ name: 'Wren', on: 'MacBook', caller: finch })
    if (!target) throw new Error('not found')
    expect(await schedule.ask({ target, text: 'a long one', wait: true, report: false, caller: finch })).toBe('"Wren" on MacBook is still working. Its answer is read with: cookrew dispatch d-1')
  })
})

describe('a machine’s models, as it says them', () => {
  it('are its ids and its default, and nothing when it withheld them', () => {
    expect(parseCatalog({ status: 'online', models: [{ id: 'claude/a' }, { id: 7 }, null], defaultModel: 'claude/a' })).toEqual({ models: ['claude/a'], defaultModel: 'claude/a' })
    expect(parseCatalog({ status: 'online', models: [], defaultModel: null })).toEqual({ models: [], defaultModel: null })
    // What a caller off the sealed road is given (route/http-view.ts): not "no models", so never read as that.
    expect(parseCatalog({ status: 'online', models: [], defaultModel: null, withheld: { providerData: true } })).toBeNull()
    expect(parseCatalog({ error: 'Unauthorized' })).toBeNull()
  })
})

describe('the name another machine’s Magpie goes by', () => {
  it('is the provider id Cookrew gives it when it connects one (magpie-remote/remotes.ts), name for name', () => {
    for (const name of ['MacBook Pro', 'Mac mini · Studio-12', 'group', '  ', 'A very long machine name that goes on well past forty characters', 'Büro-PC №2']) {
      expect(egressProviderBase(name), name).toBe(providerIdFor(name, []))
    }
  })
})

describe('what may leave this machine', () => {
  it('is the pool’s own calls and nothing near them', () => {
    expect(scheduleCall('POST', 'api/terminals')).toBe(true)
    expect(scheduleCall('POST', 'api/agents/t-1/dispatch')).toBe(true)
    expect(scheduleCall('GET', 'api/dispatches/d-1')).toBe(true)
    expect(scheduleCall('GET', 'api/terminal/t-1/turns?aroundIndex=3&limit=1')).toBe(true)
    expect(scheduleCall('GET', 'api/terminal/t-1/route')).toBe(true)
    expect(scheduleCall('GET', 'api/route?route=2')).toBe(true)
    for (const [method, route] of [
      ['GET', 'api/secrets'],
      ['POST', 'api/terminal/t-1/input'],
      ['POST', 'api/terminal/t-1/raw'],
      ['PUT', 'api/route/default'],
      ['POST', 'api/workspaces'],
      ['GET', 'api/terminal/t-1/turns'],
      ['GET', 'api/dispatches/../secrets'],
      ['POST', 'api/agents/a/b/dispatch'],
      ['DELETE', 'api/nodes/t-1']
    ]) {
      expect(scheduleCall(method, route), `${method} ${route}`).toBe(false)
    }
  })

  it('is all a whole recruit and ask ever sent', async () => {
    const { schedule, calls, mac } = setup({ working: 4, policy: { egress: { machineId: MAC, model: 'claude/claude-opus-5-5' } } })
    const where = await schedule.placeRecruit({ on: undefined, localOnly: null, caller: finch })
    if (where.where !== 'there') throw new Error('not placed elsewhere')
    await schedule.recruitThere({ ...where, name: 'Wren 2', autoName: false, preset: 'Claude Code', prompt: 'go', caller: finch })
    const target = await schedule.findAgent({ name: 'Wren', on: 'MacBook', caller: finch })
    if (!target) throw new Error('not found')
    mac.finish('d-1', 'wren-1', 1, 'ok')
    await schedule.ask({ target, text: 'go', wait: true, report: false, caller: finch })
    expect([...new Set(calls)]).toEqual([
      'GET bbb api/route?route=2',
      'POST bbb api/terminals',
      'GET bbb api/terminal/new-1/route',
      'POST bbb api/agents/wren-1/dispatch',
      'GET bbb api/dispatches/d-1',
      'GET bbb api/terminal/wren-1/turns?aroundIndex=1&limit=1'
    ])
  })
})
