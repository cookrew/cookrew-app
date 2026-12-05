import { createRoomChatStore, type RoomChatStore } from '../room-chat/room-chat-store'
import { createConsoleRoomApi, type ConsoleRoomApi } from './console-room-api'
import type { ConsoleParts } from './console-wiring'

/**
 * ONE MEMBER'S LINE INTO EVERY ROOM, FOR THIS PAGE (console-room-api.ts): made
 * the first time a shared sandbox is drawn or opened, then shared by the canvas
 * (its agents on the frame) and the Room view, so a visit holds one pass per
 * Room and one copy of each Room's messages. Never on the first load: both of
 * its readers are lazy chunks (tests/console-first-load.test.ts).
 */

export interface ConsoleRoom {
  readonly api: ConsoleRoomApi
  readonly store: RoomChatStore
}

const made = new WeakMap<ConsoleParts, ConsoleRoom>()

export function consoleRoomOf(parts: ConsoleParts): ConsoleRoom {
  const held = made.get(parts)
  if (held !== undefined) return held
  const { config, registry, session } = parts
  const api = createConsoleRoomApi({
    apiOrigin: config.apiOrigin,
    registry,
    session: {
      fresh: () => session.fresh(),
      refused: () => session.refused(),
      username: () => {
        const now = session.get()
        return now.status === 'signed-in' ? now.username : null
      }
    },
    device: () => parts.device()
  })
  const room: ConsoleRoom = { api, store: createRoomChatStore(() => api) }
  made.set(parts, room)
  return room
}
