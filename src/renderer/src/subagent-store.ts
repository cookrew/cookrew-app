// EACH AGENT'S SUBAGENTS, per card (src/shared/subagents.ts), for its face, its
// status word and the cards the full view deals after it.
//
// Its own KeyedStore, like the dials (tuning-store.ts): the sweep sends a card
// only when its list changed, and a re-render of every card on each activity
// tick would be the cost of folding it into activity. A card whose id is not
// here has no subagents this turn.

import { registerScopeState } from './machine-scope'
import { useCallback, useRef, useSyncExternalStore } from 'react'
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

/** Every card's lists at once: what the snapshot does not name has none. */
export function replaceSubagents(lists: Record<string, readonly SubagentInfo[]>): void {
  for (const id of Object.keys(subagentStore.getSnapshot())) if (!(lists[id]?.length)) subagentStore.delete(id)
  for (const [id, subs] of Object.entries(lists)) if (subs.length > 0) subagentStore.set(id, subs)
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

type Lists = Record<string, readonly SubagentInfo[]>

/**
 * These cards' subagents (a full view's crew), re-rendering only when one of
 * THEIRS changes: another workspace's subagents working do not repaint it.
 */
export function useSubagentsOf(ids: readonly string[]): Lists {
  const held = useRef<{ snap: Lists; ids: readonly string[]; out: Lists } | null>(null)
  const read = useCallback((): Lists => {
    const snap = subagentStore.getSnapshot()
    const prev = held.current
    if (prev && prev.snap === snap && prev.ids === ids) return prev.out
    const out: Record<string, readonly SubagentInfo[]> = {}
    for (const id of ids) if (snap[id]) out[id] = snap[id]
    const same = prev !== null && prev.ids === ids && Object.keys(out).length === Object.keys(prev.out).length && ids.every((id) => out[id] === prev.out[id])
    held.current = { snap, ids, out: same && prev ? prev.out : out }
    return held.current.out
  }, [ids])
  return useSyncExternalStore(subscribeAll, read, read)
}
