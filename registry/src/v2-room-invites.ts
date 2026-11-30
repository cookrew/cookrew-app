import {
  ROOM_INVITE_HOURS_DEFAULT,
  ROOM_INVITE_HOURS_MAX,
  ROOM_INVITE_HOURS_MIN,
  isRoomInviteToken,
  roomInviteUrl,
  type RoomInvite,
  type RoomInvitePreview
} from '../../src/shared/room-invites'
import { hashInvite, mintInviteToken, type StoredInvite } from './v2-room-invites-held'
import type { RoomRefusal, Rooms, StoredRoom } from './v2-rooms'

/**
 * ROOM INVITE LINKS — THE REGISTRY'S HALF (src/shared/room-invites.ts is the
 * contract; v2-room-invites-held.ts what the store keeps).
 *
 * The room's OWNER mints a link; ANYONE signed in who holds it may see which
 * room it opens and join it. Joining is the same act as the owner naming them
 * (Rooms.join → writeGuests): the same list the guest pass, the relay and the
 * sandbox's own gate admit by, so nothing at the door is new.
 *
 * AN INVITE IS NOT SPENT BY ONE USE: it admits everyone who opens it until it
 * expires or is revoked. The owner can revoke it at any time, and a change of
 * owner revokes every live one (v2-rooms-store.ts · change). Revoking stops
 * new joins only; whoever joined stays a member until the owner takes them out.
 *
 * WHAT A LINK ANSWERS, in this order: unknown or revoked → not_found; its room
 * ended → room_ended; past its time → invite_expired. A link whose room's
 * owner, or the account the sandbox is on, is under "Not me" reads as unknown:
 * such an account lets nobody in anywhere until its password changes, and a
 * stranger holding the link is not told why.
 */

/** One variant per reason, so a caller that answers one is left with the rest (TypeScript narrows whole variants only). */
export type InviteRefusal = RoomRefusal | { ok: false; reason: 'bad_invite' } | { ok: false; reason: 'invite_expired' }
type Out<T> = ({ ok: true } & T) | InviteRefusal

const HOUR_MS = 60 * 60 * 1000

export interface RoomInvitesDeps {
  readonly rooms: Rooms
  readonly now: () => number
  /** An account under "Not me" (factor store · mustChangePassword): it lets nobody in. */
  readonly standsDown: (username: string) => boolean
}

/** `expiresInHours`, when given: a whole number of hours, 1–168. */
const hoursOf = (input: unknown): number | null => {
  if (input === undefined) return ROOM_INVITE_HOURS_DEFAULT
  return typeof input === 'number' && Number.isInteger(input) && input >= ROOM_INVITE_HOURS_MIN && input <= ROOM_INVITE_HOURS_MAX ? input : null
}

export class RoomInvites {
  private readonly rooms: Rooms
  private readonly now: () => number
  private readonly standsDown: (username: string) => boolean

  constructor(deps: RoomInvitesDeps) {
    this.rooms = deps.rooms
    this.now = deps.now
    this.standsDown = deps.standsDown
  }

  /** A NEW LINK, by the room's owner. The token is in this answer and in no file. */
  mint(caller: string, id: string, expiresInHours: unknown): Out<{ invite: RoomInvite }> {
    const gated = this.rooms.gate(caller, id, 'owner')
    if (!gated.ok) return gated
    const hours = hoursOf(expiresInHours)
    if (hours === null) return { ok: false, reason: 'bad_invite' }
    const token = mintInviteToken()
    const at = this.now()
    const held: StoredInvite = { hash: hashInvite(token), createdAt: at, expiresAt: at + hours * HOUR_MS }
    if (this.rooms.store.addInvite(gated.room.deviceId, held) === null) return { ok: false, reason: 'room_ended' }
    return { ok: true, invite: { token, url: roomInviteUrl(token), expiresAt: held.expiresAt } }
  }

  /** A LINK TAKEN BACK, by the room's owner. A token that is unknown, spent, or another room's changes nothing and is no error. */
  revoke(caller: string, id: string, token: string): Out<Record<never, never>> {
    const gated = this.rooms.gate(caller, id, 'owner')
    if (!gated.ok) return gated
    if (isRoomInviteToken(token)) this.rooms.store.revokeInvite(gated.room.deviceId, hashInvite(token))
    return { ok: true }
  }

  /** WHICH ROOM A LINK OPENS: never its members, only who hosts it and who manages it. */
  preview(caller: string, token: string): Out<{ preview: RoomInvitePreview }> {
    const found = this.find(token)
    if (!found.ok) return found
    const { room, invite } = found
    const member = caller === room.account || room.guests.includes(caller)
    return {
      ok: true,
      preview: {
        room: { id: room.id, account: room.account, workspace: room.workspace, owner: room.owner },
        expiresAt: invite.expiresAt,
        ...(member ? { alreadyMember: true } : {})
      }
    }
  }

  /** THE CALLER JOINS the room the link opens; a member already is answered the room as it is. */
  accept(caller: string, token: string): Out<{ room: StoredRoom }> {
    const found = this.find(token)
    if (!found.ok) return found
    return this.rooms.join(caller, found.room.id)
  }

  private find(token: string): Out<{ room: StoredRoom; invite: StoredInvite }> {
    const held = isRoomInviteToken(token) ? this.rooms.store.byInviteHash(hashInvite(token)) : null
    if (held === null || held.invite.revokedAt !== undefined) return { ok: false, reason: 'not_found' }
    const open = this.rooms.openById(held.room.id)
    if (!open.ok) return open
    if (this.now() >= held.invite.expiresAt) return { ok: false, reason: 'invite_expired' }
    if (this.standsDown(open.room.owner) || this.standsDown(open.room.account)) return { ok: false, reason: 'not_found' }
    // The room as it is now (openById may have read a fresher record than the index's).
    return { ok: true, room: open.room, invite: held.invite }
  }
}
