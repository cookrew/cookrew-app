import type { TerminalActivity } from '../shared/turn'

/**
 * AN ACTIVITY AS WHAT CHANGED since the last one of that agent on that stream.
 *
 * The prompt of a turn went out whole with every activity of it, and it was 40 %
 * of their bytes over twenty minutes of six agents (2026-12-27). A client that
 * says `keep=1` is sent each agent whole once a connection (`activity`), and
 * after that an `activity-part`: the fields that differ from the last one SENT
 * there, and the names of those that are gone. The client puts them together
 * (native/core/source/activity_parts.go), so whoever reads an activity reads a
 * whole one.
 *
 * `gone` is there because absent has a meaning of its own: an activity has no
 * `failure`, `unsent`, `paneRead` or `mirrorless` when it is not so, and a field
 * left out as unchanged must not read as that. A field that became empty is
 * null, as in a whole one.
 *
 * `n` counts an agent's parts since its whole one. A client that holds another
 * count dials again without `keep`, and is sent whole ones.
 */
export interface ActivityPart {
  readonly terminalId: string
  readonly n: number
  readonly set?: Readonly<Record<string, unknown>>
  readonly gone?: readonly string[]
}

export type ActivityEvent = 'activity' | 'activity-part'

/** Is it in the JSON at all: a field that is undefined is not. */
const fieldsOf = (activity: TerminalActivity): Map<string, unknown> => new Map(Object.entries(activity).filter(([, value]) => value !== undefined))

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

export function activityPart(before: TerminalActivity, now: TerminalActivity, n: number): ActivityPart {
  const was = fieldsOf(before)
  const is = fieldsOf(now)
  const set = [...is].filter(([key, value]) => !was.has(key) || !same(was.get(key), value))
  const gone = [...was.keys()].filter((key) => !is.has(key))
  return {
    terminalId: now.terminalId,
    n,
    ...(set.length === 0 ? {} : { set: Object.fromEntries(set) }),
    ...(gone.length === 0 ? {} : { gone })
  }
}

/** One stream's activities, each agent whole the first time and as its parts after it. */
export function createActivityParts(send: (event: ActivityEvent, data: TerminalActivity | ActivityPart) => void): (activity: TerminalActivity) => void {
  const told = new Map<string, { readonly last: TerminalActivity; readonly n: number }>()
  return (activity) => {
    const before = told.get(activity.terminalId)
    const n = before === undefined ? 0 : before.n + 1
    told.set(activity.terminalId, { last: activity, n })
    if (before === undefined) send('activity', activity)
    else send('activity-part', activityPart(before.last, activity, n))
  }
}
