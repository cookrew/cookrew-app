import { useEffect } from 'react'
import { isRoomCard, type ChatError, type ChatRoomNow } from '../../../shared/room-chat'
import { noteRoomHead, roomHeadFor } from '../prompt/room-head'
import type { RoomMessage } from '../../../shared/room'
import { cookrew, isDemoMode, isRemoteMode } from '../api'
import { scopeEpoch } from '../machine-scope'
import { createRoomChatStore, roomKeyOf, useRoomChatState } from './room-chat-store'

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
// A render with no window (a server render, a test) is no machine's page, so it holds no room.
const pageMayHoldRoom = (): boolean => typeof window !== 'undefined' && isRemoteMode() && !isDemoMode()

/** The room whose CHAT this card is, or null for any other card. */
export function useCardRoom(card: { readonly id: string; readonly name: string } | null): CardRoom | null {
  const enabled = card !== null && pageMayHoldRoom()
  const key = roomKeyOf(null, scopeEpoch())
  const state = useRoomChatState(roomChatStore, key, null, enabled)
  const shared = enabled && state.kind === 'ready' && card !== null && isRoomCard(state.room, card)
  // What this card's prompts carry (prompt/room-head.ts): its Room's line while it is a room's, else none.
  // Not said while the room is being read or could not be: a card known a moment ago keeps its line.
  const head = shared ? roomHeadFor(state.room) : null
  const settled = !enabled || state.kind === 'ready' || state.kind === 'none'
  const cardId = card?.id ?? null
  useEffect(() => {
    if (cardId !== null && settled) noteRoomHead(cardId, head)
  }, [cardId, head, settled])
  if (!shared || state.kind !== 'ready') return null
  return { key, deviceId: null, room: state.room, messages: state.messages, error: state.error }
}

/** A member's room on another account's sandbox, by its device id (MemberRoomView.tsx). */
export function useMemberRoom(deviceId: string | null) {
  const key = roomKeyOf(deviceId ?? '-', 0)
  return { key, state: useRoomChatState(roomChatStore, key, deviceId, deviceId !== null) }
}
