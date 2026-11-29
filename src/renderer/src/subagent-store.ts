// EACH AGENT'S SUBAGENTS, per card (src/shared/subagents.ts), for its face, its
// status word and the cards the full view deals after it.
//
// Its own KeyedStore, like the dials (tuning-store.ts): the sweep sends a card
// only when its list changed, and a re-render of every card on each activity
// tick would be the cost of folding it into activity. A card whose id is not
// here has no subagents this turn.

import { registerScopeState } from './machine-scope'
import { useCallback, useSyncExternalStore } from 'react'
import { KeyedStore } from './keyed-store'
import { runningCount, type SubagentInfo } from '../../shared/subagents'

export const subagentStore = new KeyedStore<readonly SubagentInfo[]>()

// One machine's agents' subagents.
registerScopeState('agent subagents', () => subagentStore.clear())

const NONE: readonly SubagentInfo[] = []

/** A card's list arrived: an empty one means its subagents are gone. */
export function setSubagents(terminalId: string, subagents: readonly SubagentInfo[]): void {
  if (subagents.length === 0) subagentStore.delete(terminalId)
  else subagentStore.set(terminalId, subagents)
}

/** One card's subagents this turn, oldest first. Re-renders only when THIS id changes. */
export function useSubagents(id: string | null | undefined): readonly SubagentInfo[] {
  const key = id ?? ''
  const subscribe = useCallback((cb: () => void) => subagentStore.subscribeKey(key, cb), [key])
  const read = useCallback(() => (key ? subagentStore.get(key) ?? NONE : NONE), [key])
  return useSyncExternalStore(subscribe, read, read)
}

/** How many of a card's subagents are still running. */
export function useRunningSubagents(id: string | null | undefined): number {
  return runningCount(useSubagents(id))
}

const subscribeAll = (cb: () => void): (() => void) => subagentStore.subscribeGlobal(cb)
const readAll = (): Record<string, readonly SubagentInfo[]> => subagentStore.getSnapshot()

/** Every card's subagents, for the deck that deals them after their agents. */
export function useAllSubagents(): Record<string, readonly SubagentInfo[]> {
  return useSyncExternalStore(subscribeAll, readAll, readAll)
}
