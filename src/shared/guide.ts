/**
 * A GUIDE: an agent raises a short walk-through into the HITL box (owner 12-08:
 * 「agent可以调起artifacts进HITL box，当用户开始focus到对应的artifact时，边做边用
 * agent cursor提醒」). The person focuses the guide's artifact, which shows one
 * step at a time with the agent's cursor on the control to use — on the phone
 * "tap Sign in", on the Mac "Window › Devices and Simulators" — and Next tells
 * the agent the step is done. It is how a crew asks for what only a person can
 * do without a chat round trip.
 */

export interface Guide {
  readonly id: string
  readonly title: string
  /** What to do first; the agent's words, one line each. */
  readonly steps: readonly string[]
  /** Which step shows now: 0-based; steps.length means all done. */
  readonly at: number
  readonly agentId: string
  readonly agentName: string
  readonly workspaceId: string
  readonly startedAt: number
}

export interface GuideList {
  readonly guides: readonly Guide[]
}

/** The list a frame carries, read defensively: an older or newer machine never breaks the bar. */
export function readGuides(raw: unknown): Guide[] {
  const list = (raw as { guides?: unknown } | null)?.guides
  if (!Array.isArray(list)) return []
  return list.filter((g): g is Guide => !!g && typeof g === 'object' &&
    typeof (g as Guide).id === 'string' && typeof (g as Guide).title === 'string' &&
    Array.isArray((g as Guide).steps) && typeof (g as Guide).at === 'number')
}
