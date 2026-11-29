import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { cookrew } from './api'

/**
 * The desktop notifications' switch (main/notifier.ts), for the ⋯ menu. Main
 * keeps it; this reads it once and sets it. `supported` is false where there
 * is no desktop notifier (the phone's page): the row is not offered there, nor
 * before main has said which it is (`on` null), so it never shows a guess.
 *
 * One answer for the page: the fleet store reads it too (zoom/use-zoom-fleet.ts
 * · remoteAway), to keep asking the other machines what needs you while the
 * window is out of sight, which is when a notification is worth anything.
 */
let on: boolean | null = null
let asked = false
const listeners = new Set<() => void>()
const put = (next: boolean | null): void => {
  if (on === next) return
  on = next
  for (const listener of listeners) listener()
}
const supportedNow = (): boolean => {
  const api = cookrew()
  return typeof api.getNotifications === 'function' && typeof api.setNotifications === 'function'
}
const load = (): void => {
  if (asked) return
  asked = true
  try {
    if (!supportedNow()) return
    // Not answered: asked again by whoever next watches.
    void cookrew().getNotifications?.().then(put).catch(() => void (asked = false))
  } catch {
    // No bridge to ask (a page between machines): as unsupported.
  }
}

export const notificationsOn = {
  /** On, as main said; false until it has. */
  now: (): boolean => on === true,
  watch(changed: () => void): () => void {
    listeners.add(changed)
    load()
    return () => void listeners.delete(changed)
  }
}

const read = (): boolean | null => on

export function useNotificationsOn(): { supported: boolean; on: boolean | null; set: (on: boolean) => void } {
  const supported = supportedNow()
  const value = useSyncExternalStore(notificationsOn.watch, read, () => null)
  useEffect(() => {
    if (supported) load()
  }, [supported])
  const set = useCallback((next: boolean) => {
    put(next)
    void cookrew().setNotifications?.(next).then(put).catch(() => put(!next))
  }, [])
  return { supported, on: supported ? value : null, set }
}
