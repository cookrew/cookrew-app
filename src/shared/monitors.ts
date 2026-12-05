/**
 * AN AGENT'S MONITORS (Claude's Monitor tool): a command it started to watch
 * something and wake it when a line matches. Unlike a subagent, a monitor does
 * not work on its own: the agent's turn ends while it waits, and each event is
 * news that starts a turn. So a card with a live monitor is not resting: it is
 * watching (owner, 2026-11-30).
 *
 * Claude records a launch as a Monitor tool_use (its description) and its
 * result ({taskId, timeoutMs, persistent}), every event as a
 * <task-notification> with <event>, and the end as one with <status>. The main
 * process reads them (src/main/subagents.ts · mainSignalsOf) and pushes one
 * list per card; the rules here are shared with the phone.
 */

export type MonitorEnd = 'completed' | 'stopped' | 'failed' | 'killed'

export interface MonitorInfo {
  /** The task id Claude gave it: events and the end notice carry it. */
  readonly id: string
  /** Background Bash uses the same stream. Missing kind is a Monitor from older hosts. */
  readonly kind?: 'shell'
  /** The tool call's description. */
  readonly description: string
  readonly startedAt: number
  /** Its timeout, when it has one. */
  readonly timeoutMs: number | null
  /** How many events it has reported. */
  readonly events: number
  /** The newest event's line, in one line. */
  readonly lastEvent: string | null
  /** When its newest event came, or when it started. */
  readonly lastAt: number
  /** Null while it watches. */
  readonly ended: MonitorEnd | null
}

/**
 * A monitor still watching: not ended, started under the process now running
 * the session, and inside its own timeout (plus a minute's grace for the
 * expiry notice to arrive). A watcher that outlived its timeout without a
 * notice is over, whatever the record says.
 */
export const monitorLive = (m: MonitorInfo, processStartedAt: number | null, now: number = Date.now()): boolean =>
  m.ended === null &&
  (processStartedAt === null ? m.kind !== 'shell' : m.startedAt >= processStartedAt) &&
  (m.timeoutMs === null || now - m.startedAt < m.timeoutMs + 60_000)

export const liveMonitors = (all: readonly MonitorInfo[], processStartedAt: number | null, now: number = Date.now()): MonitorInfo[] =>
  all.filter((m) => monitorLive(m, processStartedAt, now))

/** Two lists say the same thing: the push is skipped when nothing a reader sees has moved. */
export function sameMonitors(a: readonly MonitorInfo[], b: readonly MonitorInfo[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i]
      return x.id === y.id && x.kind === y.kind && x.description === y.description &&
        x.startedAt === y.startedAt && x.timeoutMs === y.timeoutMs && x.events === y.events &&
        x.lastEvent === y.lastEvent && x.ended === y.ended && x.lastAt === y.lastAt
    })
  )
}
