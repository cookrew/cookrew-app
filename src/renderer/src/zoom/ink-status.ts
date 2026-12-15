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

/**
 * WATCHING, NOT WORKING, NOT RESTING (owner, 2026-11-30): a live Monitor (Claude's
 * Monitor tool) woke the agent on each event and the turn ended on "1 monitor still
 * running". The agent is neither thinking nor at rest: it waits for the next event.
 * A person still comes first, and a working agent is already saying so; being
 * parked on subagents says that first too, since the turn is not over there.
 */
export type Tone = InkStatus | 'delegating' | 'monitoring'

export const isMonitoring = (status: InkStatus, live: number): boolean => live > 0 && (status === 'idle' || status === 'done')

/** How an agent watching through monitors says it: `monitoring · 2`. */
export const monitoringWord = (n: number): string => `monitoring · ${n}`

/**
 * THE WORD, WITH BOTH KINDS OF WAITING (owner, 2026-11-30): parked on running
 * subagents, watching through monitors, or both, since an agent can wait on its
 * helpers while a monitor watches a gate. A person, a fault or its own work
 * still come first. `tone` picks the colour: the subagents' ink, or the
 * monitors' own teal.
 */
export const shellRunningWord = (n: number): string => `shell running · ${n}`

export const waitingWordOf = (status: InkStatus, running: number, live: number, fallback: string = statusWord(status), shells = 0): { word: string; tone: Tone } => {
  if (status === 'working' || status === 'waiting' || status === 'failed' || status === 'offline') return { word: fallback, tone: status }
  const parts: string[] = []
  // One kind says it its own way (`monitoring · 2`); with more than one, every count comes first
  // (`2 monitors · 1 shell`), never `monitoring · 2 · 1 shell` (owner 12-15: 修一下数字顺序).
  const kinds = [running, live, shells].filter((n) => n > 0).length
  if (running > 0) parts.push(delegatingWord(running))
  if (live > 0) parts.push(kinds > 1 ? `${live} monitor${live === 1 ? '' : 's'}` : monitoringWord(live))
  if (shells > 0) parts.push(kinds > 1 ? `${shells} shell${shells === 1 ? '' : 's'}` : shellRunningWord(shells))
  if (parts.length === 0) return { word: fallback, tone: status }
  return { word: parts.join(' · '), tone: running > 0 ? 'delegating' : 'monitoring' }
}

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
