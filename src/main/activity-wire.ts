import type { TerminalActivity } from '../shared/turn'
import { createStreamPace, differs, type StreamPace } from './stream-pace'

/**
 * AN ACTIVITY AS A DEVICE IS SENT IT.
 *
 * A device holds /api/events open for as long as it shows a machine, and with
 * six agents at work 14.8 of its 16 KB/s were activities (2026-12-27), 45 % of
 * them `lines`: the last fourteen lines of the screen, sent with every event of
 * a turn. In a turn that has a prompt no app reads them: what is shown is the
 * prompt, the status and the tools (`glance`), the question (`waitChoice`).
 *
 * They stay where they are read: an agent at rest (the card's tail, a refusal
 * in the last line), a turn nobody asked for (is there anything on this screen
 * at all), and a screen read off the pane with no terminal open here, whose
 * lines ARE the card (pane-follow.ts).
 */
export function activityOnWire(activity: TerminalActivity): TerminalActivity {
  const inTurn = activity.phase === 'thinking' || activity.phase === 'waiting'
  if (!inTurn || activity.prompt === null || activity.paneRead === true || activity.lines.length === 0) return activity
  return { ...activity, lines: [] }
}

/**
 * WHAT ONLY TICKS: it moves with every repaint of the screen and nothing a
 * person does hangs on it. The clock and the counts in the status, the words
 * being written while the agent works, where the pane is scrolled to, the
 * screen's lines, the time of the look itself.
 */
const TICKS: ReadonlySet<string> = new Set(['glance', 'lines', 'scrollRow', 'scrollBase', 'tailLines', 'updatedAt'])
/** Of the glance, the tools are what the agent does; the message is the question while it waits. */
const GLANCE_TICKS: ReadonlySet<string> = new Set(['status', 'message'])
const GLANCE_TICKS_WAITING: ReadonlySet<string> = new Set(['status'])

/** Does anything a card shows as a fact, or acts on, differ between the two? */
function acts(before: TerminalActivity, now: TerminalActivity): boolean {
  if (differs(before, now, TICKS)) return true
  // No glance is one that says nothing.
  const said = (one: TerminalActivity): object => one.glance ?? { status: null, tools: [], message: null }
  return differs(said(before), said(now), now.phase === 'waiting' ? GLANCE_TICKS_WAITING : GLANCE_TICKS)
}

/**
 * One stream's activities, paced. The tracker says four a second an agent at
 * work; three of them differed by a second on a clock.
 */
export const createActivityPace = (send: (activity: TerminalActivity) => void): StreamPace<TerminalActivity> => createStreamPace(send, acts)
