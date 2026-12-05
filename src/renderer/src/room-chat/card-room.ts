import { useEffect } from 'react'
import { isRoomCard, type ChatError, type ChatRoomNow } from '../../../shared/room-chat'
import { noteRoomHead, roomHeadFor, roomHeadOf } from '../prompt/room-head'
import type { RoomMessage } from '../../../shared/room'
import { cookrew, isDemoMode, isRemoteMode } from '../api'
import { registerScopeState, scopeEpoch } from '../machine-scope'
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

/** How long one read of this page's room answers for every reply box (a send, not a render). */
const ROOM_READ_MS = 30_000
let roomRead: { readonly at: number; readonly room: Promise<ChatRoomNow | null> } | null = null

// The room read is about ONE machine's page: another machine's is not this one.
registerScopeState('room read', () => {
  roomRead = null
})

/** Drop the held room read (a test; a machine change does it through the scope). */
export function forgetRoomRead(): void {
  roomRead = null
}

const thisPageRoom = (): Promise<ChatRoomNow | null> => {
  const now = Date.now()
  if (roomRead !== null && now - roomRead.at < ROOM_READ_MS) return roomRead.room
  // Past every message: only the room is wanted, not its lines.
  const asked = cookrew().chatRoom?.(null, 999_999_999_999)
  const room: Promise<ChatRoomNow | null> = asked
    ? asked.then(
        (answer) => (answer.ok ? answer.value.room : null),
        () => null
      )
    : Promise.resolve(null)
  roomRead = { at: now, room }
  return room
}

/**
 * A REPLY BOX'S LINE, AT SEND (quick-reply.tsx). The popover's box is on every
 * card of a boot screen, so it must ask nothing while the page draws (perf
 * remote-open): the room is read when a reply is sent, once for all boxes, and
 * the card's line noted for submitLine. A card whose line is known (its CHAT is
 * open, useCardRoom) asks nothing; a read that fails sends without a line.
 */
export async function headBeforeSend(card: { readonly id: string; readonly name: string }): Promise<void> {
  if (!pageMayHoldRoom() || roomHeadOf(card.id) !== null) return
  const room = await thisPageRoom()
  noteRoomHead(card.id, room !== null && isRoomCard(room, card) ? roomHeadFor(room) : null)
}

/** A member's room on another account's sandbox, by its device id (MemberRoomView.tsx); held in the window's store unless another is named (the console's). */
export function useMemberRoom(deviceId: string | null, store: RoomChatStore = roomChatStore) {
  const key = roomKeyOf(deviceId ?? '-', 0)
  return { key, state: useRoomChatState(store, key, deviceId, deviceId !== null) }
}
