import type { AgentPhase } from '../agent-rows'
import type { TurnPhase } from '../../../shared/turn'

/**
 * THE FIVE STATES AN INK AVATAR DRAWS (InkAvatar.tsx · status). Idle is the
 * bare ink; working laps a red third of a turn over the ensō; waiting closes
 * the red ring and blinks it with the harness mark; done is a red tick on the
 * shoulder while the reply is unread; offline fades the ink and writes a z.
 * Pure, so the mapping is tested without a DOM.
 */
export type InkStatus = 'idle' | 'working' | 'waiting' | 'done' | 'failed' | 'offline'
export type CornerMark = 'tick' | 'zee'

const OF_TURN: Record<TurnPhase | 'off', InkStatus> = { idle: 'idle', thinking: 'working', waiting: 'waiting', replied: 'done', off: 'offline' }

export const inkStatusOfTurn = (phase: TurnPhase | 'off'): InkStatus => OF_TURN[phase]

/** An agent row's status: a finished turn ticks only while its reply is unread; once looked at it is idle. */
export function inkStatusOfRow(phase: AgentPhase, unread = false): InkStatus {
  if (phase === 'done') return unread ? 'done' : 'idle'
  if (phase === 'quiet') return 'idle'
  return phase
}

/**
 * THE WORD UNDER A FACE says what the face draws (Gauge, 2026-11-01: agents
 * whose reply was read hours ago said DONE in amber over the bare idle face).
 * A read reply rests, as a quiet agent does; "done", the amber word, is the
 * unread reply only.
 */
const WORD_OF: Record<InkStatus, string> = { idle: 'resting', working: 'working', waiting: 'needs you', failed: 'failed', done: 'done', offline: 'offline' }

export const statusWord = (status: InkStatus): string => WORD_OF[status]

/**
 * PARKED ON ITS OWN SUBAGENTS (owner 2026-11-29): Claude ends its turn while
 * background agents run, so the agent reads idle, or done on the reply that
 * said it would wait. It is neither: it resumes by itself when one reports.
 * Working, needs-you, failed and offline keep their own word; a person or a
 * fault comes first, and a working agent is already saying so.
 */
export const isDelegating = (status: InkStatus, running: number): boolean => running > 0 && (status === 'idle' || status === 'done')

export const delegatingWord = (running: number): string => `waiting for ${running} subagent${running === 1 ? '' : 's'}`

/** The word under a face, with its subagents: `fallback` is the word it would say without them. */
export const shownWordOf = (status: InkStatus, running: number, fallback: string = statusWord(status)): string =>
  isDelegating(status, running) ? delegatingWord(running) : fallback

export const cornerOf = (status: InkStatus): CornerMark | null => (status === 'done' ? 'tick' : status === 'offline' ? 'zee' : null)

/**
 * WHO STANDS FIRST IN A GROUP (owner, 2026-11-17: "workspace card的agents没有按状态排序，三端修复"):
 * what needs the owner first, as the watch's crown walks them (main/watch-cards.ts · RANK):
 * waiting, failed, an unread reply, working, resting, offline. Stable within a state.
 */
export const STATUS_RANK: Record<InkStatus, number> = { waiting: 0, failed: 1, done: 2, working: 3, idle: 4, offline: 5 }

export function byStatus<T extends { readonly status: InkStatus }>(agents: readonly T[]): T[] {
  return agents.map((agent, index) => ({ agent, index })).sort((a, b) => STATUS_RANK[a.agent.status] - STATUS_RANK[b.agent.status] || a.index - b.index).map((entry) => entry.agent)
}
