import { useCallback, useSyncExternalStore } from 'react'
import type { RoomMessage } from '../../../shared/room'
import { mergeMessages, type ChatAnswer, type ChatError, type ChatRoomNow, type ChatRoomRead } from '../../../shared/room-chat'
import type { CookrewApi } from '../api'

/**
 * ONE ROOM, HELD FOR EVERY PART OF A SHARED CARD THAT DRAWS IT (the header's
 * members, the CHAT's lines, the composer's hint): read once, kept fresh while
 * anything looks, dropped when nothing does.
 *
 *   on the machine's own page (deviceId null)  the remote api asks this machine's
 *                                              api/room, every few seconds
 *   in the desktop's window (a member's view)  main's room/room-chat.ts, which
 *                                              pushes new messages (chat:event)
 *
 * A machine with no room answers so once, and is not asked again for that page.
 */

export type RoomChatState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'none' }
  | { readonly kind: 'ready'; readonly room: ChatRoomNow; readonly messages: readonly RoomMessage[]; readonly error: ChatError | null }
  | { readonly kind: 'failed'; readonly error: ChatError }

export type RoomChatApi = Pick<CookrewApi, 'chatRoom' | 'chatWatch' | 'onChatEvent'>

/** How often a machine's own page asks for new messages (a call answers once). */
export const HERE_POLL_MS = 3_000
/** How often a pushed room is read again whole (presence, members, its state). */
export const PUSHED_REREAD_MS = 20_000

const LOADING: RoomChatState = { kind: 'loading' }

interface Entry {
  state: RoomChatState
  listeners: Set<() => void>
  stop: (() => void) | null
}

export interface RoomChatStore {
  get(key: string): RoomChatState
  subscribe(key: string, deviceId: string | null, listener: () => void): () => void
  /** A message this window just said: shown at once, before the next read brings it. */
  heard(key: string, message: RoomMessage): void
}

const lastIdOf = (messages: readonly RoomMessage[]): number => messages.at(-1)?.id ?? 0

export function createRoomChatStore(api: () => RoomChatApi, timers: { every: (fn: () => void, ms: number) => () => void } = defaultTimers): RoomChatStore {
  const entries = new Map<string, Entry>()
  /** Pages with no room, for the life of this page. */
  const none = new Set<string>()

  const set = (key: string, state: RoomChatState): void => {
    const entry = entries.get(key)
    if (!entry) return
    entry.state = state
    for (const listener of entry.listeners) listener()
  }

  const apply = (key: string, answer: ChatAnswer<ChatRoomRead> | undefined): void => {
    const now = entries.get(key)?.state ?? LOADING
    if (answer === undefined) return set(key, { kind: 'none' })
    if (!answer.ok) {
      if (answer.error === 'no_room' && now.kind !== 'ready') {
        none.add(key)
        return set(key, { kind: 'none' })
      }
      return set(key, now.kind === 'ready' ? { ...now, error: answer.error } : { kind: 'failed', error: answer.error })
    }
    const held = now.kind === 'ready' ? now.messages : []
    const ended = answer.value.room.state === 'ended'
    set(key, { kind: 'ready', room: answer.value.room, messages: mergeMessages(held, answer.value.messages), error: ended ? 'room_ended' : null })
  }

  const start = (key: string, deviceId: string | null): (() => void) => {
    let stopped = false
    const read = (): void => {
      const now = entries.get(key)?.state
      const after = now?.kind === 'ready' ? lastIdOf(now.messages) : 0
      const asked = api().chatRoom?.(deviceId, after)
      if (asked === undefined) return apply(key, undefined)
      asked.then(
        (answer) => !stopped && apply(key, answer),
        () => !stopped && apply(key, { ok: false, error: 'offline' })
      )
    }
    read()
    const stops: (() => void)[] = []
    const pushed = deviceId !== null && api().chatWatch !== undefined && api().onChatEvent !== undefined
    if (pushed && deviceId !== null) {
      stops.push(
        api().onChatEvent?.((raw) => {
          const event = raw as { deviceId?: unknown; messages?: unknown; error?: unknown }
          if (event.deviceId !== deviceId) return
          const now = entries.get(key)?.state
          if (now?.kind !== 'ready') return
          const messages = Array.isArray(event.messages) ? (event.messages as RoomMessage[]) : []
          const error = typeof event.error === 'string' ? (event.error as ChatError) : now.error
          set(key, { ...now, messages: mergeMessages(now.messages, messages), error })
        }) ?? (() => undefined)
      )
      void api().chatWatch?.(deviceId, 0)
      stops.push(() => void api().chatWatch?.(deviceId, null))
    }
    stops.push(timers.every(read, pushed ? PUSHED_REREAD_MS : HERE_POLL_MS))
    return () => {
      stopped = true
      for (const stop of stops) stop()
    }
  }

  return {
    get: (key) => entries.get(key)?.state ?? (none.has(key) ? { kind: 'none' } : LOADING),
    subscribe: (key, deviceId, listener) => {
      let entry = entries.get(key)
      if (!entry) {
        entry = { state: none.has(key) ? { kind: 'none' } : LOADING, listeners: new Set(), stop: null }
        entries.set(key, entry)
      }
      entry.listeners.add(listener)
      if (entry.stop === null && !none.has(key)) entry.stop = start(key, deviceId)
      return () => {
        const held = entries.get(key)
        if (!held) return
        held.listeners.delete(listener)
        if (held.listeners.size > 0) return
        held.stop?.()
        entries.delete(key)
      }
    },
    heard: (key, message) => {
      const now = entries.get(key)?.state
      if (now?.kind === 'ready') set(key, { ...now, messages: mergeMessages(now.messages, [message]) })
    }
  }
}

const defaultTimers = {
  every: (fn: () => void, ms: number): (() => void) => {
    const timer = setInterval(fn, ms)
    return () => clearInterval(timer)
  }
}

/** The key a room is held under: the sandbox's id, or this page's own machine. */
export const roomKeyOf = (deviceId: string | null, scope: string | number): string => (deviceId !== null ? `device:${deviceId}` : `here:${scope}`)

/** A store's room, subscribed while the caller is mounted and `enabled`. */
export function useRoomChatState(store: RoomChatStore, key: string, deviceId: string | null, enabled: boolean): RoomChatState {
  // Stable while the room is the same: a new subscribe each render would drop and re-read it every time.
  const subscribe = useCallback((listener: () => void) => (enabled ? store.subscribe(key, deviceId, listener) : () => undefined), [store, key, deviceId, enabled])
  const read = useCallback(() => (enabled ? store.get(key) : NONE), [store, key, enabled])
  return useSyncExternalStore(subscribe, read, () => NONE)
}

const NONE: RoomChatState = { kind: 'none' }
