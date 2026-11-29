import type { AccountMachines } from '../../shared/zoom-fleet'
import type { FleetAgent, FleetSnapshot, FleetWorkspace } from '../../shared/fleet'
import type { RemoteMachineAnswer } from '../../shared/remote-machine-calls'
import type { CookrewApi } from './api'

/**
 * THE ACCOUNT'S OTHER MACHINES, FOR THE BROWSER DEMO (`?demoMachines`): two
 * machines beside this one, read through the same calls the app makes for a
 * real account (zoomFleetMachines, machineFleetOf, callMachine,
 * machineGaugesOf), so the devices stop draws them, pops their agents' cards
 * and reads their gauges as it does on a desktop. Absent from the URL, the
 * demo has no other machine, as before.
 */

type MachineCalls = Pick<CookrewApi, 'zoomFleetMachines' | 'machineFleetOf' | 'callMachine' | 'machineGaugesOf' | 'machineGauges' | 'machineWhy' | 'machineTrust'>

const SOLIS = '5011c0de-0000-4000-8000-000000000001'
const LINUX = 'b0b0b0b0-0000-4000-8000-000000000002'
const GB = 1024 ** 3

const agent = (id: string, name: string, harness: FleetAgent['harness'], phase: FleetAgent['phase'], reply: string | null, task: string | null = null): FleetAgent => ({
  id,
  name,
  harness,
  model: null,
  orch: false,
  phase,
  phaseSource: 'live',
  phaseSince: null,
  task,
  reply,
  turns: 3,
  attachments: []
})

const SOLIS_WORKSPACES: FleetWorkspace[] = [
  {
    id: 'solis-ws',
    name: 'My Workspace',
    icon: null,
    state: 'focused',
    agents: [
      agent('solis-a1', 'Gauge', 'claude', 'replied', 'The relay holds at 190 Mbps on the HK node.'),
      agent('solis-a2', 'Shell', 'shell', 'idle', null),
      agent('solis-a3', 'Ledger', 'codex', 'waiting', 'Which branch should the release take?'),
      agent('solis-a4', 'Tally', 'claude', 'thinking', 'Reading the gateway logs…')
    ],
    loose: [],
    counts: { agents: 4, notes: 0, browsers: 0 }
  },
  {
    id: 'solis-ops',
    name: 'Ops',
    icon: null,
    state: 'background',
    // Check: a card in the home folder, which Claude asks about before it works there (its Trust this folder).
    agents: [agent('solis-b1', 'Watch', 'claude', 'idle', 'All quiet.'), agent('solis-b2', 'Tunnel', 'shell', 'idle', null), agent('solis-b3', 'Check', 'claude', 'offline', null)],
    loose: [],
    counts: { agents: 2, notes: 0, browsers: 0 }
  }
]

const snapshotOf = (name: string, workspaces: FleetWorkspace[]): FleetSnapshot => ({
  v: 1,
  rev: 1,
  at: Date.now(),
  machine: {
    name,
    appVersion: '0.6.63',
    profile: { kind: 'server', model: null, label: null, vendor: null, os: 'linux', osVersion: null, arch: 'x64', cpus: 8, memoryGb: 31, evidence: [] },
    display: null
  },
  focusedWorkspaceId: workspaces[0]?.id ?? null,
  workspaces
})

const STATUS: Record<FleetAgent['phase'], string> = { idle: 'idle', thinking: 'working', waiting: 'waiting', replied: 'done', offline: 'offline' }

/** That machine's cards, in the shape its watch route answers (zoom/remote-machine.ts · parseRemoteCards). */
function cardsBody(workspace: string | null): unknown {
  const shown = SOLIS_WORKSPACES.filter((w) => workspace === null || w.id === workspace)
  return {
    platform: 'linux',
    workspaces: SOLIS_WORKSPACES.map((w, i) => ({ id: w.id, name: w.name, active: i === 0, agents: w.agents.length, waiting: 0, working: 0, done: 0 })),
    cards: shown.flatMap((w) =>
      w.agents.map((a) => ({
        id: a.id,
        name: a.name,
        preset: a.harness,
        orch: false,
        workspace: { id: w.id, name: w.name },
        status: STATUS[a.phase],
        word: STATUS[a.phase],
        words: a.reply ? { text: a.reply, tone: a.phase === 'thinking' ? 'working' : a.phase === 'waiting' ? 'waiting' : 'done' } : null,
        about: a.task,
        choice: null,
        items: [],
        browsers: 0,
        notes: 0
      }))
    )
  }
}

const gauges = (cpu: number, used: number, total: number): unknown => ({
  at: Date.now(),
  cpuPercent: cpu,
  memory: { usedBytes: used * GB, totalBytes: total * GB, swapUsedBytes: 0, kernelLevel: null },
  disk: { freeBytes: 177 * GB, totalBytes: 480 * GB },
  gpuPercent: null,
  gpuAbsent: true
})

export function demoMachinesWanted(search: string): boolean {
  return new URLSearchParams(search).has('demoMachines')
}

const CHECK_BLOCK = {
  kind: 'folder-untrusted',
  why: 'Claude asks before it works in /home/ubuntu, your home folder, and Cookrew does not answer that for you.',
  fix: 'Trust it once (Trust this folder, or: cookrew trust "Check"), or give this workspace a project folder. Then send again.',
  blocked: true,
  exitCode: null,
  lastLines: [],
  at: 0
}

export function demoMachineCalls(): MachineCalls {
  let checkTrusted = false
  const answer = (status: number, body: unknown): RemoteMachineAnswer => ({ status, body })
  return {
    zoomFleetMachines: async (): Promise<AccountMachines> => ({
      ok: true,
      machines: [
        { id: 'demo-this', name: 'This Mac', online: true, lastSeenAt: Date.now(), appVersion: '0.6.63', profile: null, workspaces: [], current: true },
        { id: SOLIS, name: 'Solis-Core', online: true, lastSeenAt: Date.now(), appVersion: '0.6.63', profile: null, workspaces: SOLIS_WORKSPACES.map(({ id, name }) => ({ id, name })), current: false },
        { id: LINUX, name: 'Build Box', online: false, lastSeenAt: Date.now() - 86_400_000, appVersion: '0.6.63', profile: null, workspaces: [{ id: 'bb-ws', name: 'CI' }], current: false }
      ]
    }),
    machineFleetOf: async (machineId) => (machineId === SOLIS ? snapshotOf('Solis-Core', SOLIS_WORKSPACES) : null),
    machineGauges: async () => gauges(42, 11, 16),
    machineGaugesOf: async (machineId) => (machineId === SOLIS ? gauges(2, 8, 31) : null),
    callMachine: async (machineId, method, route) => {
      // Check's folder: untrusted until its card's Trust this folder is pressed.
      if (machineId === SOLIS && route === 'api/terminal/solis-b3/launch-check') return answer(200, { failure: checkTrusted ? null : CHECK_BLOCK })
      if (machineId === SOLIS && method === 'POST' && route === 'api/terminal/solis-b3/trust') {
        checkTrusted = true
        return answer(200, { outcome: 'trusted', failure: null })
      }
      if (machineId !== SOLIS) return answer(0, null)
      if (method === 'POST') return answer(200, { ok: true })
      if (route.startsWith('api/watch/cards')) return answer(200, cardsBody(new URLSearchParams(route.split('?')[1] ?? '').get('workspace')))
      return answer(404, { error: 'not in the demo' })
    },
    machineWhy: () => null,
    machineTrust: async () => ({ trusted: true })
  }
}
