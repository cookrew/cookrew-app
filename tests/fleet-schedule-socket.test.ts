// `cookrew recruit`, `cookrew ask`, `cookrew dispatch` and `cookrew list` where they meet the pool
// (main/fleet-schedule/schedule.ts): a recruit the pool sends elsewhere makes no card here, an agent
// no workspace here has is asked on the machine that has it, and a served session reaches neither.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { cmdAsk, cmdList, cmdRecruit } from '../src/main/socket-server'
import type { SocketServerDeps } from '../src/main/socket-server'
import type { FleetSchedule, RecruitPlace, RemoteTarget } from '../src/main/fleet-schedule/schedule'
import type { PoolMachine } from '../src/main/fleet-schedule/pool'
import { WorkspaceStore } from '../src/main/store'
import { nameFromPrompt } from '../src/shared/agent-name'
import type { CliRequest, TerminalNodeData } from '../src/shared/model'

const MAC = 'bbbbbbbb-0000-4000-8000-000000000002'
const terminal = (id: string, name: string): TerminalNodeData => ({
  kind: 'terminal', id, name, preset: 'Claude Code', command: 'claude', cwd: '/tmp/home-repo',
  orch: false, role: null, position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
})
const request = (cmd: string, args: string[], terminalId: string, flags: Record<string, string | boolean> = {}): CliRequest => ({ id: 'r', cmd, args, flags, terminalId })
const macbook = { node: { id: MAC, name: 'MacBook', self: false, sandbox: false, online: true, load: null, cpus: 10, sameWorkspace: true }, snapshot: null, appVersion: null } as PoolMachine
const wren: RemoteTarget = { machineId: MAC, machineName: 'MacBook', agentId: 'wren-1', agentName: 'Wren' }

function setup(options: { place?: RecruitPlace; found?: RemoteTarget | null; served?: boolean } = {}) {
  const store = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-fleet-socket-')), 'data'))
  store.renameWorkspace(store.focusedId, 'Home')
  const me = store.addNode(terminal('t1', 'Finch')) as TerminalNodeData
  const fleet = {
    cmd: vi.fn(async () => 'the pool'),
    placeRecruit: vi.fn(async () => options.place ?? ({ where: 'here', route: null, why: 'this machine is idle', news: false } as const)),
    recruitThere: vi.fn(async () => 'Recruited "Fix the tests" (Claude Code) on MacBook'),
    findAgent: vi.fn(async () => options.found ?? null),
    ask: vi.fn(async () => 'All green.'),
    dispatch: vi.fn(async () => null),
    placedBy: vi.fn(() => [{ agentId: 'new-1', machineId: MAC, machineName: 'MacBook', name: 'Fix the tests', by: 't1', at: 1 }])
  } satisfies FleetSchedule
  const spawnTerminal = vi.fn()
  const deps = {
    store,
    agents: { list: () => [], lookup: () => undefined },
    spawnTerminal,
    addWorkspaceDir: vi.fn(),
    listWorkspaces: () => store.list(),
    isServed: () => options.served === true,
    // Present, and never used by a recruit made elsewhere: that machine types the prompt itself.
    dispatch: { dispatch: vi.fn(async () => ({ status: 202, body: { dispatchId: 'd-1' } })), settled: vi.fn(async () => undefined), get: vi.fn(() => ({ state: 'delivered' })) },
    fleet
  } as unknown as SocketServerDeps
  const others = (): TerminalNodeData[] => store.workspaceState(store.focusedId).nodes.filter((n): n is TerminalNodeData => n.kind === 'terminal' && n.id !== me.id)
  return { deps, fleet, me, others, spawnTerminal }
}

describe('cookrew recruit, placed by the pool', () => {
  it('makes no card here when the pool sends it to another machine, and answers that machine’s words', async () => {
    const { deps, fleet, me, others, spawnTerminal } = setup({ place: { where: 'there', machine: macbook, route: null, why: 'this machine is busy (4 of 4 agents working); MacBook is idle' } })
    const said = await cmdRecruit(request('recruit', [], me.id, { prompt: 'fix the tests' }), deps)
    expect(said).toBe('Recruited "Fix the tests" (Claude Code) on MacBook')
    expect(others()).toEqual([])
    expect(spawnTerminal).not.toHaveBeenCalled()
    expect((deps.dispatch as unknown as { dispatch: ReturnType<typeof vi.fn> }).dispatch).not.toHaveBeenCalled()
    expect(fleet.placeRecruit).toHaveBeenCalledWith({ on: undefined, localOnly: null, caller: { cardId: 't1', name: 'Finch', workspaceName: 'Home' } })
    expect(fleet.recruitThere).toHaveBeenCalledWith(expect.objectContaining({ machine: macbook, name: nameFromPrompt('fix the tests'), autoName: true, preset: 'Claude Code', prompt: 'fix the tests' }))
  })

  it('makes it here as before when the pool keeps it, on the egress route when one is set', async () => {
    const { deps, me, others, spawnTerminal } = setup({ place: { where: 'here', route: 'macbook/claude/claude-opus-5-5', why: 'this machine is idle', news: false } })
    const said = await cmdRecruit(request('recruit', ['Wren'], me.id), deps)
    const [made] = others()
    expect(made.name).toBe('Wren')
    expect(made.route).toBe('macbook/claude/claude-opus-5-5')
    expect(spawnTerminal).toHaveBeenCalledTimes(1)
    expect(said).toContain('Recruited "Wren" (Claude Code) into workspace "Home", wired to you')
    expect(said).toContain('Models: macbook/claude/claude-opus-5-5 (the egress)')
    expect(said).not.toContain('Made on this machine')
  })

  it('says why it stayed on a busy machine', async () => {
    const { deps, me } = setup({ place: { where: 'here', route: null, why: 'every machine is busy; this machine is the least loaded (4 of 4 agents working)', news: true } })
    expect(await cmdRecruit(request('recruit', ['Wren'], me.id), deps)).toContain('Made on this machine: every machine is busy; this machine is the least loaded (4 of 4 agents working)')
  })

  it('tells the pool what can only be made here, and passes --on as it was typed', async () => {
    const { deps, fleet, me } = setup()
    await cmdRecruit(request('recruit', ['Wren'], me.id, { role: 'Reviewer', on: 'MacBook' }), deps).catch(() => undefined)
    expect(fleet.placeRecruit).toHaveBeenCalledWith(expect.objectContaining({ on: 'MacBook', localOnly: '--role is a role saved on this machine' }))
    await expect(cmdRecruit(request('recruit', ['Lark'], me.id, { on: true }), deps)).rejects.toThrow('--on needs a machine: its name, here, or auto.')
  })

  it('never asks the pool for a served session: its recruit stays on this machine', async () => {
    const { deps, fleet, me, others } = setup({ served: true, place: { where: 'there', machine: macbook, route: null, why: 'x' } })
    await cmdRecruit(request('recruit', ['Wren'], me.id), deps)
    expect(fleet.placeRecruit).not.toHaveBeenCalled()
    expect(others().map((n) => n.name)).toEqual(['Wren'])
    await expect(cmdRecruit(request('recruit', ['Lark'], me.id, { on: 'MacBook' }), deps)).rejects.toThrow('This build cannot place an agent on another machine. Nothing was created.')
  })
})

describe('cookrew ask, across machines', () => {
  it('asks the agent on the machine --on names', async () => {
    const { deps, fleet, me } = setup({ found: wren })
    expect(await cmdAsk(request('ask', ['Wren', 'how are the tests?'], me.id, { on: 'MacBook' }), deps)).toBe('All green.')
    expect(fleet.findAgent).toHaveBeenCalledWith({ name: 'Wren', on: 'MacBook', caller: { cardId: 't1', name: 'Finch', workspaceName: 'Home' } })
    expect(fleet.ask).toHaveBeenCalledWith({ target: wren, text: 'how are the tests?', wait: true, report: false, caller: { cardId: 't1', name: 'Finch', workspaceName: 'Home' } })
  })

  it('looks on the other machines for a name no workspace here has, and passes --no-wait --report on', async () => {
    const { deps, fleet, me } = setup({ found: wren })
    await cmdAsk(request('ask', ['Wren', 'go'], me.id, { 'no-wait': true, report: true }), deps)
    expect(fleet.findAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Wren', on: undefined }))
    expect(fleet.ask).toHaveBeenCalledWith(expect.objectContaining({ wait: false, report: true }))
  })

  it('keeps the refusal it always gave when no machine has the name', async () => {
    const { deps, me } = setup({ found: null })
    await expect(cmdAsk(request('ask', ['Wren', 'go'], me.id), deps)).rejects.toThrow("Agent 'Wren' not found in any workspace or among your connections. Run 'cookrew list --all'.")
  })

  it('never looks elsewhere for a served session, and refuses its --on', async () => {
    const { deps, fleet, me } = setup({ found: wren, served: true })
    await expect(cmdAsk(request('ask', ['Wren', 'go'], me.id), deps)).rejects.toThrow(/not found in any workspace/)
    await expect(cmdAsk(request('ask', ['Wren', 'go'], me.id, { on: 'MacBook' }), deps)).rejects.toThrow('The owner’s other machines are not reached from a served workspace.')
    expect(fleet.findAgent).not.toHaveBeenCalled()
    expect(fleet.ask).not.toHaveBeenCalled()
  })

  it('refuses raw bytes to another machine', async () => {
    const { deps, me } = setup({ found: wren })
    await expect(cmdAsk(request('ask', ['Wren'], me.id, { raw: '\\r', on: 'MacBook' }), deps)).rejects.toThrow(/--raw types into a terminal of this machine/)
  })
})

describe('cookrew list', () => {
  it('names the agents this card placed on other machines', () => {
    const { deps, me } = setup()
    const said = cmdList(request('list', [], me.id), deps)
    expect(said).toContain('Agents you placed on other machines')
    expect(said).toContain('  - name: "Fix the tests", on: "MacBook"')
  })
})
