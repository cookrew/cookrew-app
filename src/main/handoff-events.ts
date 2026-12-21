import type { BrowserHandoff } from '../shared/browser-handoff'
import type { ArtifactHandoff } from './artifact-handoffs'
import type { HandoffOutcome } from './browser-handoff'
import type { CookrewEvent, EventLog } from './event-log'

export const HANDOFF_STARTED = 'handoff.started'
export const HANDOFF_ENDED = 'handoff.ended'

type End = Exclude<ArtifactHandoff['state'], 'pending'>
type Handoff = BrowserHandoff | ArtifactHandoff
type Log = Pick<EventLog, 'append' | 'flush' | 'query'>

type Facts = {
  kind: 'browser' | 'artifact'
  handoffId: string
  agentId: string
  agentName: string
  artifactId?: string
  version?: number
  /** A room member it was handed to by name. */
  to?: string
}

function factsOf(handoff: Handoff): Facts {
  const common = { handoffId: handoff.id, agentId: handoff.agentId, agentName: handoff.agentName }
  return 'artifactId' in handoff
    ? { ...common, kind: 'artifact', artifactId: handoff.artifactId, version: handoff.version, ...(handoff.to ? { to: handoff.to } : {}) }
    : { ...common, kind: 'browser' }
}

function readFacts(details: string | undefined): Facts | null {
  try {
    const raw = JSON.parse(details ?? '') as Partial<Facts> | null
    if (!raw || (raw.kind !== 'browser' && raw.kind !== 'artifact') || typeof raw.handoffId !== 'string' ||
      typeof raw.agentId !== 'string' || typeof raw.agentName !== 'string') return null
    return { kind: raw.kind, handoffId: raw.handoffId, agentId: raw.agentId, agentName: raw.agentName }
  } catch {
    return null
  }
}

/** A handoff's request and feedback are private content, not event details. */
export function createHandoffEvents(deps: { log: Log; workspaceName: (id: string) => string; now?: () => number }) {
  const now = deps.now ?? Date.now
  function base(handoff: Handoff): CookrewEvent {
    return {
      type: HANDOFF_STARTED, entityId: handoff.cardId, entityName: handoff.cardName,
      workspaceId: handoff.workspaceId, workspaceName: deps.workspaceName(handoff.workspaceId),
      actor: 'agent', timestamp: handoff.startedAt
    }
  }
  function write(event: CookrewEvent): void {
    // These low-volume events must be on disk before a quit can cut a handoff.
    try {
      deps.log.append(event)
    } finally {
      deps.log.flush()
    }
  }
  function end(start: CookrewEvent, facts: Facts, outcome: End, by: string, at: number): void {
    write({
      ...start, type: HANDOFF_ENDED, timestamp: at,
      actor: outcome === 'returned' || outcome === 'declined' ? 'user' : 'agent',
      details: JSON.stringify({ ...facts, outcome, by }),
      ...(by === 'restart' ? {} : { durationMs: Math.max(0, at - start.timestamp) })
    })
  }
  return {
    opened(handoff: Handoff): void {
      write({ ...base(handoff), details: JSON.stringify(factsOf(handoff)) })
    },
    browserClosed(handoff: BrowserHandoff, outcome: HandoffOutcome, by: string): void {
      end(base(handoff), factsOf(handoff), outcome === 'done' ? 'returned' : outcome, by, now())
    },
    artifactClosed(handoff: ArtifactHandoff): void {
      if (handoff.state !== 'pending') {
        end(base(handoff), factsOf(handoff), handoff.state, handoff.by ?? 'unknown', handoff.closedAt ?? now())
      }
    },
    /** Browser waits cannot survive process loss. This runs before the new daemon serves CLI calls.
     * Artifact waits survive and are never cancelled here. A recovered timestamp is when we found
     * the interruption, not when the previous daemon stopped. */
    recoverBrowser(): void {
      const pending = new Map<string, { event: CookrewEvent; facts: Facts }>()
      for (const event of deps.log.query({ types: [HANDOFF_STARTED, HANDOFF_ENDED] })) {
        const facts = readFacts(event.details)
        if (facts?.kind !== 'browser') continue
        if (event.type === HANDOFF_STARTED) pending.set(facts.handoffId, { event, facts })
        else pending.delete(facts.handoffId)
      }
      for (const { event, facts } of pending.values()) end(event, facts, 'cancelled', 'restart', now())
    }
  }
}
