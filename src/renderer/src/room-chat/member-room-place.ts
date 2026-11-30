import { useSyncExternalStore } from 'react'
import type { MemberRoomRow } from '../../../shared/room-chat'

/**
 * THE ROOM A MEMBER HAS OPEN in this window (MemberRoomView.tsx): another
 * account's sandbox, entered from the devices stop. While one is open the
 * window's own box steps aside (Dock.tsx), as it does inside a machine.
 */

let open: MemberRoomRow | null = null
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const listener of listeners) listener()
}

export const memberRoomPlace = {
  get: (): MemberRoomRow | null => open,
  open(room: MemberRoomRow): void {
    open = room
    emit()
  },
  close(): void {
    if (open === null) return
    open = null
    emit()
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}

export const useMemberRoomOpen = (): MemberRoomRow | null => useSyncExternalStore(memberRoomPlace.subscribe, memberRoomPlace.get, memberRoomPlace.get)
