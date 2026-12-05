import { registerScopeState } from '../machine-scope'
import { roomContextLine, roomHasMembers } from '../../../shared/room'
import type { ChatRoomNow } from '../../../shared/room-chat'

/**
 * WHICH CARDS ON THIS PAGE ARE A ROOM'S, AND THE LINE THEIR PROMPTS CARRY
 * (owner, 2026-12-04: the room's Claude, asked from the owner's own composer
 * "is pseudoyu here?", said it was a one-to-one session). A card is a room's
 * when the page's machine says so (room-chat/card-room.ts · useCardRoom, which
 * notes it here); live-line.ts · submitLine sends the words to such a card under
 * this line, in the same paste. Only the owner's page holds a room's card
 * (the console, the desktop's guest view), so the speaker is the owner.
 */

let heads: ReadonlyMap<string, string> = new Map()

// A head is about a card of ONE machine: another machine's cards are not this room's.
registerScopeState('room heads', () => {
  heads = new Map()
})

/** The line for this page's view of a room: the owner speaking, while anyone else is in it; else none. */
export function roomHeadFor(room: Pick<ChatRoomNow, 'role' | 'owner' | 'workspace' | 'members'>): string | null {
  if (room.role !== 'owner') return null
  const facts = { workspace: room.workspace, owner: room.owner, members: room.members }
  return roomHasMembers(facts) ? roomContextLine(facts, room.owner) : null
}

/** This card's head now: a line, or null when it is no room's (or a room of the owner alone). */
export function noteRoomHead(cardId: string, head: string | null): void {
  if ((heads.get(cardId) ?? null) === head) return
  const next = new Map(heads)
  if (head === null) next.delete(cardId)
  else next.set(cardId, head)
  heads = next
}

export const roomHeadOf = (cardId: string): string | null => heads.get(cardId) ?? null
