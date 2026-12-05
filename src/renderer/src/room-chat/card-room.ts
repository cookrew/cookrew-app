import { isRoomCard, type ChatError, type ChatRoomNow } from '../../../shared/room-chat'
import type { RoomMessage } from '../../../shared/room'
import { cookrew, isDemoMode, isRemoteMode } from '../api'
import { scopeEpoch } from '../machine-scope'
import { createRoomChatStore, roomKeyOf, useRoomChatState, type RoomChatStore } from './room-chat-store'

/**
 * WHICH CARD IS A ROOM, AND ITS ROOM (Room UX v5). A card is shared when its
 * machine is a sandbox with a room and the room names that card as its agent.
 * The owner sees it on the sandbox's own page (the desktop's guest view, the
 * console): this page's machine is asked once whether it has a room. A
 * desktop's own cards are never a room's: nothing is asked there.
 */

export const roomChatStore = createRoomChatStore(() => cookrew())

export interface CardRoom {
  readonly key: string
  /** Null on the machine's own page. */
  readonly deviceId: string | null
  readonly room: ChatRoomNow
  readonly messages: readonly RoomMessage[]
  /** Why words cannot be said just now (ended, offline, removed); null when they can. */
  readonly error: ChatError | null
}

/** This machine's own page may hold a room: a page served by a machine, or the console's machine. */
const pageMayHoldRoom = (): boolean => isRemoteMode() && !isDemoMode()

/** The room whose CHAT this card is, or null for any other card. */
export function useCardRoom(card: { readonly id: string; readonly name: string } | null): CardRoom | null {
  const enabled = card !== null && pageMayHoldRoom()
  const key = roomKeyOf(null, scopeEpoch())
  const state = useRoomChatState(roomChatStore, key, null, enabled)
  if (!enabled || state.kind !== 'ready' || card === null || !isRoomCard(state.room, card)) return null
  return { key, deviceId: null, room: state.room, messages: state.messages, error: state.error }
}

/** A member's room on another account's sandbox, by its device id (MemberRoomView.tsx); held in the window's store unless another is named (the console's). */
export function useMemberRoom(deviceId: string | null, store: RoomChatStore = roomChatStore) {
  const key = roomKeyOf(deviceId ?? '-', 0)
  return { key, state: useRoomChatState(store, key, deviceId, deviceId !== null) }
}
