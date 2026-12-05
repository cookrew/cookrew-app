import type { RoomCardsClient } from '../../shared/room-cards-client'

/**
 * A ROOM'S CARDS, FROM THIS DESKTOP (Room UX v5 §3): the client is shared with the
 * console's page (shared/room-cards-client.ts); main adds the window's IPC to it here.
 */
export * from '../../shared/room-cards-client'

/** The cards' IPC, beside the room's (the owner's window only: index.ts wraps every handler in ownerOnly). */
export function registerRoomCardsIpc(handle: (channel: string, handler: (...args: unknown[]) => unknown) => void, cards: RoomCardsClient): void {
  handle('chat:cards', (deviceId) => cards.cards(deviceId))
  handle('chat:card-thumb', (deviceId, cardId) => cards.thumb(deviceId, cardId))
  handle('chat:card-note', (deviceId, cardId) => cards.note(deviceId, cardId))
  handle('chat:card-note-write', (deviceId, cardId, content) => cards.writeNote(deviceId, cardId, content))
  handle('chat:card-note-new', (deviceId, content) => cards.newNote(deviceId, content))
  handle('chat:card-browse', (deviceId, cardId, action) => cards.browse(deviceId, cardId, action))
  handle('chat:card-grant', (deviceId, cardId, username, on) => cards.grant(deviceId, cardId, username, on))
}
