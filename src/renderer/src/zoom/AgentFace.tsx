import { useMemo } from 'react'
import { InkAvatar } from './InkAvatar'
import { useRunningSubagents, useSubagents } from '../subagent-store'
import { useMonitors } from '../monitor-store'
import { waitingWordOf, type InkStatus, type Tone } from './ink-status'

/**
 * AN AGENT'S FACE WITH ITS SUBAGENTS: InkAvatar, given the states of the
 * card's subagents this turn (subagent-store.ts), so it draws the beads and
 * the count seal. The console's own avatars (remote machines' agents) stay on
 * InkAvatar, which cannot read the store under the console's first-load budget.
 */
export function AgentFace(props: React.ComponentProps<typeof InkAvatar>): React.JSX.Element {
  const subs = useSubagents(props.id)
  const states = useMemo(() => (subs.length > 0 ? subs.map((s) => s.state) : undefined), [subs])
  const monitors = useMonitors(props.id)
  return <InkAvatar {...props} subagents={states} monitoring={monitors.length} />
}

/**
 * The word under an agent's face and the class it wears, with its subagents:
 * "waiting for 2 subagents" in ink while it is parked on them (ink-status.ts ·
 * shownWordOf), otherwise `word`, the word it says today.
 */
export function useAgentWord(id: string, status: InkStatus, word: string): { word: string; tone: Tone } {
  const running = useRunningSubagents(id)
  const activity = useMonitors(id)
  const shells = activity.filter((task) => task.kind === 'shell').length
  return waitingWordOf(status, running, activity.length - shells, word, shells)
}
