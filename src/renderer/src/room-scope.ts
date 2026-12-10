import { useSyncExternalStore } from 'react'
import { memberRoom, subscribeRoomScope, type RoomGuest } from './room-scope-state'
import { subscribeMachineScope } from './machine-scope'

// Everything the scope is, for a caller that also wants the hook (views, the console's room).
export * from './room-scope-state'

/**
 * A ROOM AS A VIEW READS IT (the box, a card's reply box): is this page a
 * member's view of a room. The scope itself is room-scope-state.ts, which no
 * React module may depend on.
 */
export const useMemberRoom = (): RoomGuest | null =>
  useSyncExternalStore(
    (listener) => {
      const offRoom = subscribeRoomScope(listener)
      const offScope = subscribeMachineScope(listener)
      return () => {
        offRoom()
        offScope()
      }
    },
    memberRoom,
    memberRoom
  )
