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
 * EVERY FINISHED REPLY IS ONE (owner, 2026-12-24), a turn another agent asked
 * for too: it stands unread in the capsule like any other. A turn can fall quiet
 * before its session file closes it (turn-tracker.ts · restOf: working, `idle`,
 * then `replied`), so a rest after work still owes its reply. Settled is the end
 * of what was said: a wait answered, or a reply read or gone on from (`replied`
 * to `idle`, or to work again), wherever that was. The first sight of an agent is
 * never a moment, nor a reply no work was seen before: a boot, a reconnect or a
 * new workspace says nothing.
 */
export type Moment = 'reply' | 'settled'

interface Seen {
  readonly phase: TurnPhase
  /** Work was seen, and no reply since. */
  readonly owed: boolean
}

const WORKING: ReadonlySet<TurnPhase> = new Set(['thinking', 'waiting'])

export function createMomentTracker(): {
  observe: (terminalId: string, phase: TurnPhase) => Moment | null
  forget: (terminalId: string) => void
} {
  let seen: ReadonlyMap<string, Seen> = new Map()
  return {
    observe(terminalId, phase) {
      const before = seen.get(terminalId)
      const owed = WORKING.has(phase) || (phase !== 'replied' && (before?.owed ?? false))
      if (before?.phase !== phase || before.owed !== owed) seen = new Map([...seen, [terminalId, { phase, owed }]])
      if (!before || before.phase === phase) return null
      if (phase === 'replied') return before.owed ? 'reply' : null
      if (before.phase === 'waiting' || before.phase === 'replied') return 'settled'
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
 * that machine (native/app/remote_notices.go) and said it over IPC. Checked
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
