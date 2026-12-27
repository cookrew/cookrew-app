import type { TerminalActivity } from '../shared/turn'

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
