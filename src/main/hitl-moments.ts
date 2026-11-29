import type { TurnPhase } from '../shared/turn'
import type { ArtifactMoment, MomentNote } from './notifier'

/**
 * WHEN AN AGENT'S REPLY IS NEWS, READ OFF ITS PHASES (plan
 * docs/hitl-cross-workspace-2026-11-15 · phase 3). The tracker's activity is
 * the one stream every agent passes through, mirrored or not: a mirrorless
 * agent's closed turn is announced as `replied` too (turn-tracker.ts ·
 * restingPhase). So a reply is the moment a phase goes from working or
 * waiting to `replied`, unread; the log's `turn.completed` is not used here,
 * because only a mirrored agent writes one.
 *
 * A turn another agent asked for (a dispatch: the activity names it, or the
 * tracker holds it armed at any point of the turn) is that agent's answer, not
 * the owner's news. Settled is the end of what was said: a wait answered (the
 * phase left `waiting`) or a reply read (`replied` to `idle`), wherever it was
 * answered or read. The first sight of an agent is never a moment: a boot, a
 * reconnect or a new workspace says nothing.
 */
export type Moment = 'reply' | 'settled'

interface Seen {
  readonly phase: TurnPhase
  /** The turn in hand was asked for by a dispatch. */
  readonly dispatched: boolean
}

const WORKING: ReadonlySet<TurnPhase> = new Set(['thinking', 'waiting'])

export function createMomentTracker(): {
  observe: (terminalId: string, phase: TurnPhase, dispatched: boolean) => Moment | null
  forget: (terminalId: string) => void
} {
  let seen: ReadonlyMap<string, Seen> = new Map()
  const keep = (id: string, next: Seen): void => {
    seen = new Map([...seen, [id, next]])
  }
  return {
    observe(terminalId, phase, dispatched) {
      const before = seen.get(terminalId)
      const asked = WORKING.has(phase) ? (before?.dispatched ?? false) || dispatched : false
      keep(terminalId, { phase, dispatched: asked })
      if (!before || before.phase === phase) return null
      if (phase === 'replied' && WORKING.has(before.phase)) return before.dispatched || dispatched ? null : 'reply'
      if (before.phase === 'waiting' || (before.phase === 'replied' && phase === 'idle')) return 'settled'
      return null
    },
    forget(terminalId) {
      if (seen.has(terminalId)) seen = new Map([...seen].filter(([id]) => id !== terminalId))
    }
  }
}

/**
 * WHAT AN AGENT MADE OR CHANGED, AS THE LOG SAYS IT (owner, 2026-11-28): the
 * rows the bar's ARTIFACTS group is folded from (renderer: zoom/
 * hitl-artifacts.ts · KIND_OF, GONE_TYPES, WORKSPACE_GONE), read here so a notification is told
 * for what that group will hold. An agent's or the orchestrator's only: the
 * owner's own changes are logged too, and are never news to the owner.
 */
interface LogRow {
  readonly type: string
  readonly entityId: string
  readonly entityName: string
  readonly workspaceId: string
  readonly workspaceName: string
  readonly actor: string
}

const ARTIFACT_OF: Readonly<Record<string, { itemKind: 'note' | 'browser'; made: boolean }>> = {
  'note.created': { itemKind: 'note', made: true },
  'note.updated': { itemKind: 'note', made: false },
  'browser.created': { itemKind: 'browser', made: true },
  'browser.navigated': { itemKind: 'browser', made: false }
}
const ARTIFACT_ENDS: ReadonlySet<string> = new Set(['note.deleted', 'browser.closed'])
const AGENT_ACTORS: ReadonlySet<string> = new Set(['agent', 'orch'])

/** The moment a log row is, when an agent made or changed a note or a browser; else null. */
export function artifactMomentOf(row: LogRow): ArtifactMoment | null {
  const what = ARTIFACT_OF[row.type]
  if (!what || !AGENT_ACTORS.has(row.actor)) return null
  return { kind: 'artifact', itemId: row.entityId, ...what, title: row.entityName, workspaceId: row.workspaceId, workspaceName: row.workspaceName }
}

/** What a row ends, whoever ended it: a card deleted or closed, or a whole workspace (its one row stands for every card in it); else null. */
export function artifactEndOf(row: LogRow): { item: string } | { workspace: string } | null {
  if (ARTIFACT_ENDS.has(row.type)) return { item: row.entityId }
  return row.type === 'workspace.deleted' ? { workspace: row.entityId } : null
}

/**
 * A CARD OF ANOTHER MACHINE THAT NEEDS THE OWNER, as the window read it off
 * that machine (renderer: zoom/remote-notes.ts) and said it over IPC. Checked
 * here word by word: what a window sends is not trusted to be a moment.
 */
const WORDS_MAX = 200
const word = (value: unknown): string | null => (typeof value === 'string' && value !== '' && value.length <= WORDS_MAX ? value : null)

export function remoteMomentOf(raw: unknown): MomentNote | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const [id, machineId, machineName, workspaceId, workspaceName] = [r.id, r.machineId, r.machineName, r.workspaceId, r.workspaceName].map(word)
  if (!id || !machineId || !machineName || !workspaceId || !workspaceName) return null
  const name = typeof r.name === 'string' ? r.name.slice(0, WORDS_MAX) : ''
  const place = { machine: { id: machineId, name: machineName }, workspaceId, workspaceName }
  if (r.kind === 'waiting' || r.kind === 'reply') return name ? { kind: r.kind, agentId: id, name, ...place } : null
  if (r.kind !== 'artifact' || (r.itemKind !== 'note' && r.itemKind !== 'browser')) return null
  // Read off a log's fold, which does not say made from changed: said as changed.
  return { kind: 'artifact', itemId: id, itemKind: r.itemKind, made: false, title: name, ...place }
}
