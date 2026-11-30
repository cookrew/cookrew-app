// EACH AGENT'S LIVE MONITORS (src/shared/monitors.ts), per card, for its face and
// its state word. A monitor does not work: it waits for news. So a card with one
// is not resting, and the word says `monitoring · N` in its own colour.

import { registerScopeState } from './machine-scope'
import { useCallback, useSyncExternalStore } from 'react'
import { KeyedStore } from './keyed-store'
import type { MonitorInfo } from '../../shared/monitors'

export const monitorStore = new KeyedStore<readonly MonitorInfo[]>()

// One machine's agents' monitors.
registerScopeState('agent monitors', () => monitorStore.clear())

const NONE: readonly MonitorInfo[] = []

/** A card's monitors arrived: an empty list means it watches nothing now. */
export function setMonitors(terminalId: string, monitors: readonly MonitorInfo[]): void {
  if (monitors.length === 0) monitorStore.delete(terminalId)
  else monitorStore.set(terminalId, monitors)
}

/** Every card's list at once (a phone's stream opening): what it does not name watches nothing. */
export function replaceMonitors(lists: Record<string, readonly MonitorInfo[]>): void {
  for (const id of Object.keys(monitorStore.getSnapshot())) if (!lists[id]?.length) monitorStore.delete(id)
  for (const [id, monitors] of Object.entries(lists)) if (monitors.length > 0) monitorStore.set(id, monitors)
}

/** One card's live monitors. Re-renders only when THIS id changes. */
export function useMonitors(id: string | null | undefined): readonly MonitorInfo[] {
  const key = id ?? ''
  const subscribe = useCallback((cb: () => void) => monitorStore.subscribeKey(key, cb), [key])
  const read = useCallback(() => (key ? monitorStore.get(key) ?? NONE : NONE), [key])
  return useSyncExternalStore(subscribe, read, read)
}
