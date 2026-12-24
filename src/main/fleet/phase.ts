// PHASE HONESTY: the feed speaks the board's verdict in the contract's words,
// and never claim more than the board knows.
//
//   working → thinking   waiting → waiting   unread → replied
//   done    → idle       offline → offline
//
// The source passes through unchanged: a probe stays a probe (the multiplexer
// calls a busy Claude idle), a ledger row stays last-known. Nothing here may
// upgrade one to 'live'.

import { ledgerPhase, livePhase, type BoardPhase, type BoardRow, type BoardSource } from '../../shared/board'
import type { TerminalActivity, TurnRecord } from '../../shared/turn'
import type { AgentPhase, PhaseSource } from '../../shared/fleet'

const PHASE_OF_BOARD: Readonly<Record<BoardPhase, AgentPhase>> = {
  working: 'thinking',
  waiting: 'waiting',
  unread: 'replied',
  done: 'idle',
  offline: 'offline'
}

export function agentPhaseOf(phase: BoardPhase): AgentPhase {
  return PHASE_OF_BOARD[phase]
}

/** Identity on purpose: the board's three sources ARE the contract's three. */
export function phaseSourceOf(source: BoardSource): PhaseSource {
  return source
}

export interface AgentPhaseVerdict {
  phase: AgentPhase
  source: PhaseSource
}

/** A board row's verdict, exactly. */
export function verdictOfRow(row: Pick<BoardRow, 'phase' | 'source'>): AgentPhaseVerdict {
  return { phase: agentPhaseOf(row.phase), source: phaseSourceOf(row.source) }
}

/**
 * One terminal's verdict with the board's own precedence (board.ts · mergeBoard
 * rule 1): L1 live beats L2 probe beats L3 ledger. Every agent gets one — the
 * board drops a terminal with no history, a level cannot drop a seated agent.
 */
export function phaseVerdict(
  activity: TerminalActivity | undefined,
  probe: BoardPhase | undefined,
  history: readonly TurnRecord[] | undefined
): AgentPhaseVerdict {
  if (activity) return { phase: agentPhaseOf(livePhase(activity)), source: 'live' }
  if (probe) return { phase: agentPhaseOf(probe), source: 'probe' }
  const last = history && history.length > 0 ? history[history.length - 1] : undefined
  return { phase: agentPhaseOf(ledgerPhase(last)), source: 'ledger' }
}

/** The phases a card shows while a turn is its own: none may become offline directly. */
const TURN_PHASES: ReadonlySet<AgentPhase> = new Set(['thinking', 'waiting', 'replied'])

/**
 * A CARD IS NOT OFFLINE WHILE IT HOLDS LIVE STATE (owner, 2026-12-06: a
 * stateful agent is never set offline; only an idle one may go offline).
 *
 * The ledger can only say what it last recorded, so a card with no live or
 * probe signal comes back 'offline' whatever it is doing. A card with a
 * monitor or background shell watching, or a subagent still running, reads
 * idle instead (its views add the watch words). A card whose last phase was a
 * turn reads idle first; only from there may it decay to offline.
 */
export function phaseOfSilence(phase: AgentPhase, stateful: boolean, previous: AgentPhase | undefined): AgentPhase {
  if (phase !== 'offline') return phase
  if (stateful) return 'idle'
  if (previous !== undefined && TURN_PHASES.has(previous)) return 'idle'
  return 'offline'
}

/** When the agent's last message was said, by the newest of what is known: the transcript's (last-said.ts), the turn in hand's prompt, the last recorded turn's end; null when none. */
export function saidAtOf(
  verdict: AgentPhaseVerdict,
  activity: TerminalActivity | undefined,
  history: readonly TurnRecord[],
  transcript?: number
): number | null {
  const ended = history.length > 0 ? (history[history.length - 1].endedAt ?? null) : null
  const inTurn = verdict.source === 'live' && (verdict.phase === 'thinking' || verdict.phase === 'waiting')
  const began = inTurn ? (activity?.turnStartedAt ?? null) : null
  const newest = Math.max(began ?? 0, ended ?? 0, transcript ?? 0)
  return newest > 0 ? newest : null
}

/**
 * When the phase began, as far as this verdict can say. Live: the turn's start
 * while thinking/waiting, else the last turn's end. Ledger: the last turn's
 * end. Probe: unknown from the verdict alone — the builder carries the moment
 * it first saw the phase instead (see build.ts · phaseSince).
 */
export function phaseSinceOf(
  verdict: AgentPhaseVerdict,
  activity: TerminalActivity | undefined,
  history: readonly TurnRecord[] | undefined
): number | null {
  const last = history && history.length > 0 ? history[history.length - 1] : undefined
  // Never `updatedAt`: it moves on every activity push, and a since that moves
  // is a delta per tick that says nothing.
  if (verdict.source === 'live' && activity) {
    if (verdict.phase === 'thinking' || verdict.phase === 'waiting') return activity.turnStartedAt ?? null
    return last?.endedAt ?? null
  }
  if (verdict.source === 'ledger') return last?.endedAt ?? null
  return null
}
