import { isRoomInviteToken, type RoomInvite, type RoomInvitePreview } from '../shared/room-invites'
import { isRoomId, type RoomsWire } from '../shared/rooms-answer'
import type { RoomView } from '../shared/rooms'

/**
 * ROOM INVITE LINKS OVER IPC (shared/room-invites.ts).
 *
 * Four channels, each a call of THIS desktop's own account client, so each acts
 * as whoever is signed in here:
 *
 *   room-invites:new      the room's owner makes a link    (the registry refuses anyone else: not_owner)
 *   room-invites:revoke   the room's owner takes one back
 *   room-invite:lookup    any signed-in account: which room a link opens
 *   room-invite:accept    any signed-in account: join it
 *
 * Like the account surface (account-ipc.ts), this module never touches ipcMain:
 * main registers every channel through its `ownerOnly` sender guard, so a page
 * the app merely renders (a browser card) can neither mint a link nor join a
 * room in the owner's name. Being the room's owner is the registry's question,
 * not this module's: accepting works for any account signed in here.
 *
 * A token is a secret. It is checked for shape, handed to the client, and never
 * logged.
 */

export const ROOM_INVITE_CHANNELS = ['room-invites:new', 'room-invites:revoke', 'room-invite:lookup', 'room-invite:accept'] as const

export type RoomInviteChannel = (typeof ROOM_INVITE_CHANNELS)[number]

export type RoomInviteHandler = (...args: readonly unknown[]) => unknown

/** The four calls of the account client (account-v2.ts · Accounts). */
export interface RoomInviteClient {
  roomInvitesNew(roomId: string): Promise<RoomsWire<RoomInvite>>
  roomInvitesRevoke(roomId: string, token: string): Promise<RoomsWire<true>>
  roomInviteLookup(token: string): Promise<RoomsWire<RoomInvitePreview>>
  roomInviteAccept(token: string): Promise<RoomsWire<RoomView>>
}

/** What a renderer sent that is no room id or no token: refused before anything is asked. */
const BAD_INPUT = { ok: false, error: 'bad_input' } as const

export function roomInviteHandlers(client: RoomInviteClient): Record<RoomInviteChannel, RoomInviteHandler> {
  return {
    'room-invites:new': (roomId: unknown) => (isRoomId(roomId) ? client.roomInvitesNew(roomId) : Promise.resolve(BAD_INPUT)),
    'room-invites:revoke': (roomId: unknown, token: unknown) =>
      isRoomId(roomId) && isRoomInviteToken(token) ? client.roomInvitesRevoke(roomId, token) : Promise.resolve(BAD_INPUT),
    'room-invite:lookup': (token: unknown) => (isRoomInviteToken(token) ? client.roomInviteLookup(token) : Promise.resolve(BAD_INPUT)),
    'room-invite:accept': (token: unknown) => (isRoomInviteToken(token) ? client.roomInviteAccept(token) : Promise.resolve(BAD_INPUT))
  }
}

/** Register every channel through `register` (main wraps each in `ownerOnly`). */
export function registerRoomInviteIpc(register: (channel: RoomInviteChannel, handler: RoomInviteHandler) => void, client: RoomInviteClient): void {
  const handlers = roomInviteHandlers(client)
  for (const channel of ROOM_INVITE_CHANNELS) register(channel, handlers[channel])
}
