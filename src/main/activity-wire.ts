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

/**
 * WHAT ONLY TICKS: it moves with every repaint of the screen and nothing a
 * person does hangs on it. The clock and the counts in the status, the words
 * being written while the agent works, where the pane is scrolled to, the
 * screen's lines, the time of the look itself. A field that is not here goes
 * at once, one added later included.
 */
const TICKS: ReadonlySet<string> = new Set(['glance', 'lines', 'scrollRow', 'scrollBase', 'tailLines', 'updatedAt'])

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Does anything a card shows as a fact, or acts on, differ between the two? */
export function acts(before: TerminalActivity, now: TerminalActivity): boolean {
  const was = before as unknown as Record<string, unknown>
  const is = now as unknown as Record<string, unknown>
  for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
    if (!TICKS.has(key) && !same(was[key], is[key])) return true
  }
  // Of the glance, the tools are what it does; the message is the question while it waits.
  return !same(before.glance?.tools ?? [], now.glance?.tools ?? []) || (now.phase === 'waiting' && !same(before.glance?.message, now.glance?.message))
}

/** How long an agent's ticking waits: the status it shows counts seconds. */
export const ACTIVITY_TICK_MS = 1_000

export interface ActivityPace {
  push(activity: TerminalActivity): void
  close(): void
}

/**
 * ONE STREAM'S ACTIVITIES, PACED: at most one a second an agent while only
 * something ticks, at once when something changed. The tracker says four a
 * second an agent at work; three of them differed by a second on a clock. The
 * last thing said always goes out, so a card never rests on an older one.
 */
export function createActivityPace(send: (activity: TerminalActivity) => void, tickMs: number = ACTIVITY_TICK_MS): ActivityPace {
  interface Told {
    readonly last: TerminalActivity
    readonly at: number
    readonly next: TerminalActivity | null
    readonly timer: ReturnType<typeof setTimeout> | null
  }
  const told = new Map<string, Told>()
  const tell = (activity: TerminalActivity): void => {
    const timer = told.get(activity.terminalId)?.timer
    if (timer) clearTimeout(timer)
    told.set(activity.terminalId, { last: activity, at: performance.now(), next: null, timer: null })
    send(activity)
  }
  return {
    push: (activity) => {
      const before = told.get(activity.terminalId)
      const wait = before === undefined ? 0 : before.at + tickMs - performance.now()
      if (before === undefined || wait <= 0 || acts(before.last, activity)) {
        tell(activity)
        return
      }
      const timer =
        before.timer ??
        setTimeout(() => {
          const next = told.get(activity.terminalId)?.next
          if (next) tell(next)
        }, wait)
      told.set(activity.terminalId, { ...before, next: activity, timer })
    },
    close: () => {
      for (const { timer } of told.values()) if (timer) clearTimeout(timer)
      told.clear()
    }
  }
}
