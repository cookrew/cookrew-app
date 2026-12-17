import type { RoomChat } from '../../shared/room-chat-client'

/**
 * A SHARED CARD'S ROOM, FROM THIS DESKTOP (Room UX v5): the client is shared with the
 * console's page (shared/room-chat-client.ts); main adds the window's IPC to it here.
 */
export * from '../../shared/room-chat-client'

/**
 * THE ROOM'S IPC, for the owner's window only (index.ts wraps every handler in
 * ownerOnly). `chat:event` is pushed, never handled.
 */
export function registerRoomChatIpc(handle: (channel: string, handler: (...args: unknown[]) => unknown) => void, chat: RoomChat): void {
  handle('chat:rooms', () => chat.rooms())
  handle('chat:room', (deviceId, after) => chat.room(deviceId, after))
  handle('chat:post', (deviceId, text) => chat.post(deviceId, text))
  handle('chat:send', (deviceId, text) => chat.send(deviceId, text))
  handle('chat:action', (deviceId, action) => chat.action(deviceId, action))
  handle('chat:watch', (deviceId, after) => chat.watch(deviceId, after))
  handle('chat:share', (deviceId, typed) => chat.share(deviceId, typed))
  handle('chat:leave', (deviceId) => chat.leave(deviceId))
  handle('chat:collab', (deviceId, on, ack) => chat.collab(deviceId, on, ack))
}
