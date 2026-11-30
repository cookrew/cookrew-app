import type { CookrewApi } from '../api'
import type { RoomView } from '../../../shared/rooms'
import type { RoomsWire } from '../../../shared/rooms-answer'
import { guestTransport, ownerTransport, type RoomApi, type RoomTransport } from './room-transport'

/**
 * ROOMS, ONE IMPLEMENTATION AND TWO WAYS IN (redesign 2026-11-30). The views
 * (RoomsSurface.tsx and what it draws) take a RoomsTransport and never ask
 * which surface they are on:
 *
 *   the desktop   rooms:* IPC → main → the account client (account-v2.ts),
 *                 and into a room by the machine call path or the guest client;
 *   the console   the registry with this page's session (console/console-rooms.ts),
 *                 and into a room through the relay.
 *
 * WHICH WAY IN is the room's ACCOUNT: the sandbox's own account reaches it as
 * its owner's machine; anybody else, the new owner after a hand-over too, as a
 * guest. WHAT IS SHOWN is the room's OWNER: who manages members.
 */

export type RoomsAnswer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string }

export interface RoomsTransport {
  /** Every room this account owns or is a member of, newest activity first. */
  list(): Promise<RoomsAnswer<readonly RoomView[]>>
  /** The room's whole member list, as its owner wants it. */
  share(roomId: string, usernames: readonly string[]): Promise<RoomsAnswer<RoomView>>
  transfer(roomId: string, username: string): Promise<RoomsAnswer<RoomView>>
  leave(roomId: string): Promise<RoomsAnswer<true>>
  /** The room's own API on its sandbox, as this person reaches it. */
  inside(room: RoomView, me: string): RoomTransport
}

/** Every refusal, as one plain sentence; the registry's own words are never shown. */
export const ROOMS_COPY = {
  bad_members: 'Those are not usernames. Type usernames with spaces or commas between them.',
  unknown_user: 'Nobody on cookrew.dev has one of those usernames.',
  unknownNamed: (names: readonly string[]): string => `Nobody on cookrew.dev is called ${names.map((one) => `@${one}`).join(', ')}.`,
  guest_full: 'A room holds at most 20 people.',
  not_owner: 'Only the room’s owner can change who is in it.',
  not_found: 'This room is gone.',
  room_ended: 'This sandbox has ended, and its room with it. Nothing can change now.',
  not_member: 'Only someone in the room can be its owner.',
  owner_must_transfer: 'You own this room. Hand it to a member first, or end the sandbox.',
  rate_limited: 'Too many changes to rooms this hour. Try again later.',
  offline: 'cookrew.dev could not be reached just now.',
  signedOut: 'Sign in to cookrew.dev again to manage rooms.',
  notHere: 'Rooms cannot be managed from this window.',
  failed: 'That did not work. Try again.'
} as const

type Refusal = { readonly ok: false; readonly error?: string; readonly reason?: string; readonly usernames?: readonly string[] }

/** The sentence for a refusal, by its code. */
export function roomsSentence(refusal: Refusal): string {
  const code = refusal.error ?? refusal.reason ?? ''
  if (code === 'unknown_user') return refusal.usernames && refusal.usernames.length > 0 ? ROOMS_COPY.unknownNamed(refusal.usernames) : ROOMS_COPY.unknown_user
  if (code === 'session-expired' || code === 'no_account' || code === 'unauthenticated') return ROOMS_COPY.signedOut
  if (code === 'not_owner' && refusal.reason === 'not_owner' && refusal.error === undefined) return ROOMS_COPY.notHere
  const known = (ROOMS_COPY as Record<string, unknown>)[code]
  return typeof known === 'string' && code !== 'failed' ? known : ROOMS_COPY.failed
}

/** A wire answer (or the bridge's own refusal, or nothing) as the views take it. */
export function roomsAnswerOf<T>(wire: RoomsWire<T> | Refusal | null | undefined): RoomsAnswer<T> {
  if (wire && wire.ok === true) return { ok: true, value: (wire as { value: T }).value }
  if (!wire) return { ok: false, why: ROOMS_COPY.failed }
  return { ok: false, why: roomsSentence(wire) }
}

export type RoomsApi = Pick<CookrewApi, 'roomsList' | 'roomsShare' | 'roomsTransfer' | 'roomsLeave'> & RoomApi

/** The desktop's: null on a bridge without the rooms channels (an older main, the phone). */
export function desktopRooms(api: RoomsApi): RoomsTransport | null {
  const { roomsList, roomsShare, roomsTransfer, roomsLeave } = api
  if (!roomsList || !roomsShare || !roomsTransfer || !roomsLeave) return null
  const asked = async <T,>(call: () => Promise<RoomsWire<T> | Refusal>): Promise<RoomsAnswer<T>> => roomsAnswerOf(await call().catch(() => null))
  return {
    list: () => asked(roomsList),
    share: (roomId, usernames) => asked(() => roomsShare(roomId, usernames)),
    transfer: (roomId, username) => asked(() => roomsTransfer(roomId, username)),
    leave: (roomId) => asked(() => roomsLeave(roomId)),
    inside: (room, me) => (room.account === me ? ownerTransport(api, room.deviceId) : guestTransport(api, room.account, room.deviceId))
  }
}

/** Is this person the room's owner: the one who manages members. */
export const ownsRoom = (room: RoomView, me: string): boolean => room.owner === me

/** The members other than the owner: what a PUT of the member list names. */
export const memberNames = (room: RoomView): string[] => room.members.filter((one) => one.username !== room.owner).map((one) => one.username)
