import { seatedView } from './machine-view'
import type { CanvasMachine } from './DevicesCanvas'
import type { MachineView, MarkView } from './zoom-model'

/**
 * ANOTHER ACCOUNT'S SANDBOX, SHARED WITH THIS ONE (a Room it is a member of;
 * guest report 2026-12-04). Drawn at the devices stop as every machine is (a
 * laptop frame, its workspace, its agents), named as its owner's and said to be
 * shared with you. It is never this account's machine: the canvas gives it no
 * owner's action (Remove, rename, launch settings, end), and no word of it says
 * "your". Pure: the console and the desktop each read the rooms their own way.
 */

export interface SharedSandbox {
  readonly deviceId: string
  /** The sandbox's account: whose it is. */
  readonly account: string
  /** The room's workspace on it ("main"). */
  readonly workspace: string
  readonly state: 'open' | 'ended'
}

/** One of its agents, as the room lets a member see it (shared/room-cards.ts · MemberCard 'agent'). */
export interface SharedAgent {
  readonly id: string
  readonly name: string
  readonly status: string
}

const agentsWord = (n: number): string => `${n} ${n === 1 ? 'agent' : 'agents'}`

export const SHARED_WORDS = {
  name: (account: string): string => `@${account}’s sandbox`,
  /** Under its name: shared, and how many agents when they can be read here. */
  caption: (agents: number | null): string => (agents === null ? 'Shared with you' : `Shared with you · ${agentsWord(agents)}`),
  /** On its screen where its agents cannot be read from this surface (the console holds no member's pass). */
  unseen: 'Its agent opens in the Cookrew app',
  /** The console's line for the one selected (console/SelectedSandbox.tsx). */
  selected: (account: string, workspace: string): string => `@${account} shared ${workspace} with you. Work in it from the Cookrew app, under Devices.`
} as const

/** The same account, in any case. */
export const sameAccount = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Its one workspace, with its agents when they were read; else a sentence where its faces would be. */
function sharedMark(sandbox: SharedSandbox, agents: readonly SharedAgent[] | null): MarkView {
  const seated = agents?.flatMap((agent) => seatedView({ id: agent.id, name: agent.name, harness: '', phase: agent.status }) ?? []) ?? null
  const waitingCount = seated?.filter((agent) => agent.phase === 'waiting').length ?? 0
  return {
    id: sandbox.workspace,
    name: sandbox.workspace,
    presets: [],
    waiting: waitingCount > 0,
    waitingCount,
    browsers: null,
    notes: null,
    deck: [],
    ...(seated === null ? { unseen: SHARED_WORDS.unseen } : { agents: seated })
  }
}

/** The sandbox as the devices stop draws a machine. `agents` null: this surface cannot read them. */
export function sharedMachineView(sandbox: SharedSandbox, agents: readonly SharedAgent[] | null): MachineView {
  const mark = sharedMark(sandbox, agents)
  return {
    id: sandbox.deviceId,
    name: SHARED_WORDS.name(sandbox.account),
    local: false,
    online: sandbox.state === 'open',
    detail: 'listed',
    workspaces: [{ id: mark.id, name: mark.name, presets: [], waiting: mark.waiting }],
    marks: [mark],
    agents: agents === null ? null : (mark.agents?.length ?? 0),
    waiting: agents === null ? null : mark.waitingCount
  }
}

/** One shared frame on the devices canvas (DevicesCanvas.tsx): lit, never the account's to act on. */
export function sharedCanvasMachine(sandbox: SharedSandbox, agents: readonly SharedAgent[] | null, selected = false): CanvasMachine {
  const view = sharedMachineView(sandbox, agents)
  return { view, say: null, caption: SHARED_WORDS.caption(view.agents), standing: 'shared', openable: true, shared: true, ...(selected ? { selected: true } : {}) }
}
