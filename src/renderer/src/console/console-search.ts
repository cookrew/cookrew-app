import type { ConsoleMachine } from './console-devices'
import type { InkStatus } from '../zoom/ink-status'

/**
 * THE CONSOLE'S SEARCH, AS THE DESKTOP'S (BoardSearch.tsx, owner 2026-12-05:
 * the console's Devices level works as the desktop's). The desktop's box lists
 * one machine's board; the console has every machine of the account and no
 * machine entered, so it lists what every machine it can read says: each
 * agent (name, task line, workspace, machine) and the browsers and notes each
 * workspace's tile shows (its deck: the newest few, which is all a machine's
 * summary carries).
 *
 * DRAWN AS THE DESKTOP'S BOARD DRAWS IT (RosterPanel.tsx, popover; owner
 * 2026-12-06: "console的device页的搜索框 不一致"): the same panel — BOARD, its
 * count, the kind chips a search shows — and the same rows, each with its rail,
 * harness face, chips and latest line (agent-roster.css). A PICK OPENS THE ROW
 * ITSELF, as a board row is a handoff, not an expand: the agent in its
 * machine's crew, a browser or note at its own full view.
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
      readonly preset: string
      readonly orch: boolean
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
        agents.push({ kind: 'agent', key: `${view.id}|${agent.id}`, ...at, agent: agent.id, name: agent.name, preset: agent.preset, orch: agent.orch, status: agent.status, word: agent.word, line: agent.line })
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
  /** Into a machine: its workspace's crew with the agent it names in sight, or an artifact's own full view. */
  readonly enter: (machine: string, workspace: string, side: 'agents' | 'items', agent?: string | null, item?: string | null) => void
}

/**
 * What a picked row does, as the desktop's board row does (RosterPanel.tsx ·
 * open): the row's OWN place, never a card floated over the Devices canvas.
 * An agent opens in its machine's crew; a browser or note at its full view.
 */
export function pickRow(row: SearchRow, deps: PickDeps): void {
  if (row.kind === 'agent') return deps.enter(row.machine, row.workspace, 'agents', row.agent)
  deps.enter(row.machine, row.workspace, 'items', null, row.item)
}

/** "3/12 working": the ⋯ menu's first line, as the desktop's, over every machine it can read. */
export function workingOf(rows: readonly SearchRow[]): { working: number; total: number } {
  const agents = rows.filter((row) => row.kind === 'agent')
  return { working: agents.filter((row) => row.kind === 'agent' && row.status === 'working').length, total: agents.length }
}

// ── THE BOARD'S SECTIONS (board-sections.ts): the desktop groups a search by kind,
//    agents then browsers then notes, each kind's first few and an "all N" under it.
//    The console does the same over every machine's rows.

/** The kinds, the desktop's order. */
export const ROW_KINDS = ['agent', 'browser', 'note'] as const
export type RowKind = (typeof ROW_KINDS)[number]
export type BoardKind = 'all' | RowKind

export const KIND_WORDS: Record<RowKind, { one: string; many: string }> = {
  agent: { one: 'agent', many: 'agents' },
  browser: { one: 'browser', many: 'browsers' },
  note: { one: 'note', many: 'notes' }
}

/** Rows each kind shows under ALL before its "all N" row. */
export const SECTION_CAP = 5

export type KindCounts = Record<RowKind, number>

export function kindCountsOf(rows: readonly SearchRow[]): KindCounts {
  const counts: KindCounts = { agent: 0, browser: 0, note: 0 }
  for (const row of rows) counts[row.kind] += 1
  return counts
}

/** "4 agents · 1 browser · 1 note": only the kinds that found something. */
export function foundWords(counts: KindCounts): string {
  const parts = ROW_KINDS.filter((kind) => counts[kind] > 0).map((kind) => `${counts[kind]} ${counts[kind] === 1 ? KIND_WORDS[kind].one : KIND_WORDS[kind].many}`)
  return parts.length > 0 ? parts.join(' · ') : 'nothing found'
}

/** The rows a kind shows: all of them, or only that kind's. The keys walk this list. */
export const rowsOfKind = (rows: readonly SearchRow[], kind: BoardKind): SearchRow[] =>
  kind === 'all' ? ROW_KINDS.flatMap((one) => rows.filter((row) => row.kind === one)) : rows.filter((row) => row.kind === kind)

export type BoardEntry =
  | { readonly kind: 'head'; readonly of: RowKind; readonly count: number }
  | { readonly kind: 'row'; readonly row: SearchRow; readonly at: number }
  | { readonly kind: 'more'; readonly of: RowKind; readonly count: number; readonly hidden: number }

/**
 * The panel's entries. A kind chip shows that kind whole, no heads. ALL shows
 * each kind under its head, the first `cap` of it and an "all N" under them;
 * `at` is the row's place in the walked list (rowsOfKind), for the keys.
 */
export function boardEntries(rows: readonly SearchRow[], kind: BoardKind, cap: number = SECTION_CAP): BoardEntry[] {
  let at = 0
  const rowsOf = (of: RowKind): BoardEntry[] =>
    rows
      .filter((row) => row.kind === of)
      .map((row) => {
        const entry: BoardEntry = { kind: 'row', row, at }
        at += 1
        return entry
      })
  if (kind !== 'all') return rowsOf(kind)
  const out: BoardEntry[] = []
  for (const of of ROW_KINDS) {
    const found = rowsOf(of)
    if (found.length === 0) continue
    out.push({ kind: 'head', of, count: found.length })
    out.push(...found.slice(0, cap))
    if (found.length > cap) out.push({ kind: 'more', of, count: found.length, hidden: found.length - cap })
  }
  return out
}
