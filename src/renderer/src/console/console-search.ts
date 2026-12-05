import type { ConsoleMachine } from './console-devices'
import type { InkStatus } from '../zoom/ink-status'

/**
 * THE CONSOLE'S SEARCH, AS THE DESKTOP'S (BoardSearch.tsx, owner 2026-12-05:
 * the console's Devices level works as the desktop's). The desktop's box lists
 * one machine's board; the console has every machine of the account and no
 * machine entered, so it lists what every machine it can read says: each
 * agent (name, task line, workspace, machine) and the browsers and notes each
 * workspace's tile shows (its deck: the newest few, which is all a machine's
 * summary carries). An agent picked is stood on on the canvas, its card
 * popped; a browser or note goes into that workspace's artifacts there.
 */

export type SearchRow =
  | {
      readonly kind: 'agent'
      readonly key: string
      readonly machine: string
      readonly machineName: string
      readonly workspace: string
      readonly workspaceName: string
      readonly agent: string
      readonly name: string
      readonly status: InkStatus
      readonly word: string
      readonly line: string
    }
  | {
      readonly kind: 'browser' | 'note'
      readonly key: string
      readonly machine: string
      readonly machineName: string
      readonly workspace: string
      readonly workspaceName: string
      readonly item: string
      readonly name: string
      readonly line: string
    }

/** As many rows as the drop shows: a query narrows them, the rest is a sentence. */
export const SEARCH_SHOWN = 60

/** Waiting on you first, then failed, then working, then the rest: who needs a look is on top. */
const RANK: Readonly<Record<InkStatus, number>> = { waiting: 0, failed: 1, working: 2, done: 3, idle: 4, offline: 5 }

/** Every row the account's readable machines give, machine by machine, as the canvas draws them. */
export function searchRowsOf(machines: readonly ConsoleMachine[]): SearchRow[] {
  const agents: SearchRow[] = []
  const items: SearchRow[] = []
  for (const machine of machines) {
    // Only a lit screen's: what the canvas draws (ConsoleDevicesView.tsx · canvasMachineOf).
    const view = machine.say === null && machine.standing === 'live' ? machine.view : null
    if (!view) continue
    for (const mark of view.marks) {
      const at = { machine: view.id, machineName: view.name, workspace: mark.id, workspaceName: mark.name }
      for (const agent of mark.agents ?? []) {
        agents.push({ kind: 'agent', key: `${view.id}|${agent.id}`, ...at, agent: agent.id, name: agent.name, status: agent.status, word: agent.word, line: agent.line })
      }
      for (const item of mark.deck) {
        items.push({ kind: item.kind, key: `${view.id}|${item.id}`, ...at, item: item.id, name: item.title || item.host || (item.kind === 'browser' ? 'Browser' : 'Note'), line: item.kind === 'browser' ? item.host : item.line })
      }
    }
  }
  // Stable: within a rank, the canvas's own order.
  const ranked = agents.map((row, i) => ({ row, i })).sort((a, b) => rankOf(a.row) - rankOf(b.row) || a.i - b.i).map(({ row }) => row)
  return [...ranked, ...items]
}

const rankOf = (row: SearchRow): number => (row.kind === 'agent' ? RANK[row.status] : 9)

/** Every word of the query is somewhere in the row: its name, line, workspace, machine or state. */
export function matchRows(rows: readonly SearchRow[], query: string): SearchRow[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0)
  if (words.length === 0) return [...rows]
  return rows.filter((row) => {
    const text = [row.name, row.line, row.workspaceName, row.machineName, row.kind === 'agent' ? row.word : row.kind].join(' ').toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** How many agents wait on you, across the machines: the box's count while it is closed. */
export const waitingOf = (rows: readonly SearchRow[]): number => rows.filter((row) => row.kind === 'agent' && row.status === 'waiting').length

/** ↑ and ↓ through the list, round from either end; from nowhere, the first or the last. */
export function stepActive(at: number, count: number, by: 1 | -1): number {
  if (count <= 0) return -1
  if (at < 0 || at >= count) return by > 0 ? 0 : count - 1
  return (at + by + count) % count
}

export interface PickDeps {
  /** Stand on an agent on the canvas (zoom/canvas-pick.ts); false with no canvas drawn. */
  readonly askPick: (spot: { machine: string; workspace: string; agent: string }) => boolean
  /** Into a machine: a workspace's agents or artifacts, or an agent. */
  readonly enter: (machine: string, workspace: string, side: 'agents' | 'items', agent?: string | null) => void
}

/** What a picked row does: an agent's card pops on the canvas (or, with no canvas, it opens there); an artifact goes to its workspace's artifacts. */
export function pickRow(row: SearchRow, deps: PickDeps): void {
  if (row.kind === 'agent') {
    if (!deps.askPick({ machine: row.machine, workspace: row.workspace, agent: row.agent })) deps.enter(row.machine, row.workspace, 'agents', row.agent)
    return
  }
  deps.enter(row.machine, row.workspace, 'items')
}

/** "3/12 working": the ⋯ menu's first line, as the desktop's, over every machine it can read. */
export function workingOf(rows: readonly SearchRow[]): { working: number; total: number } {
  const agents = rows.filter((row) => row.kind === 'agent')
  return { working: agents.filter((row) => row.kind === 'agent' && row.status === 'working').length, total: agents.length }
}
