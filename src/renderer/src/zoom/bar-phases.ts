import { useSyncExternalStore } from 'react'
import { sharedZoomFleet, type ZoomFleet } from './use-zoom-fleet'

/**
 * THIS MACHINE'S AGENTS' phaseSince, FROM ITS OWN FLEET (owner, 2026-12-05;
 * BarMarks.tsx). A mark on an agent names its reason by the fleet's phaseSince
 * (shared/fleet.ts, main/fleet/build.ts), the value MyGo writes and compares, so
 * the bar reads the same: the crew rows (agent-rows.ts) carry no such time.
 */

export interface PhaseMark {
  readonly phase: 'waiting' | 'replied'
  readonly since: number | null
}
export type PhaseMap = ReadonlyMap<string, PhaseMark>

const NO_PHASES: PhaseMap = new Map()

/**
 * This machine's waiting and replied agents' phaseSince, off the page's fleet
 * store (use-zoom-fleet.ts: this desktop's own feed, live while the bar is
 * mounted). The same map while none of those moved: a fleet delta comes for
 * every working agent's status line, and the bar must not redraw for it.
 */
export function createPhaseReader(read: () => ZoomFleet): () => PhaseMap {
  let lastFleet: ZoomFleet | null = null
  let last: PhaseMap = NO_PHASES
  let lastKey = ''
  return () => {
    const fleet = read()
    if (fleet === lastFleet) return last
    lastFleet = fleet
    const local = fleet.machines.find((m) => m.local)
    const rows = (local?.workspaces ?? []).flatMap((w) => w.agents).filter((a) => a.phase === 'waiting' || a.phase === 'replied')
    const key = rows.map((a) => `${a.id}:${a.phase}:${a.phaseSince}`).join(' ')
    if (key === lastKey) return last
    lastKey = key
    last = new Map(rows.map((a) => [a.id, { phase: a.phase as PhaseMark['phase'], since: a.phaseSince }]))
    return last
  }
}

/** The start of this reason as the fleet says it; null when the fleet's phase is not that reason, or not known. */
export function sinceFor(phases: PhaseMap, id: string, why: 'waiting' | 'reply'): number | null {
  const mark = phases.get(id)
  return mark && mark.phase === (why === 'waiting' ? 'waiting' : 'replied') ? mark.since : null
}

let readPhases: (() => PhaseMap) | null = null
const phasesNow = (): PhaseMap => (readPhases ??= createPhaseReader(() => sharedZoomFleet().get()))()
const subscribeFleet = (listener: () => void): (() => void) => sharedZoomFleet().subscribe(listener)

/** This machine's agents' phaseSince (BarGroups.tsx). */
export function useLocalPhases(): PhaseMap {
  return useSyncExternalStore(subscribeFleet, phasesNow, () => NO_PHASES)
}
