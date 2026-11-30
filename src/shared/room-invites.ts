/**
 * ROOM INVITE LINKS (owner 2026-11-30): beside inviting by username, a room's
 * owner makes a LINK. Whoever opens it signs in with their own account, sees
 * which room it is, confirms, and is a member, without the owner knowing their
 * username first.
 *
 * THE TOKEN TRAVELS IN THE URL'S FRAGMENT, never its query: a fragment is not
 * sent to any server, written to an access log or carried in a Referer, so the
 * link's secret reaches only the page that reads it and the registry it asks.
 *
 * AN INVITE IS NOT SPENT BY ONE USE. It admits everyone who opens it until it
 * expires (1–168 hours, 24 by default) or the owner revokes it, which they can
 * do at any time. Revoking an invite takes nobody out of the room: membership
 * is the room's one list, however a name got onto it.
 *
 * Contract only: pure data and parsers, no I/O.
 */

/* ── registry routes (errors are { error, message } as everywhere in /v2) ───

THE ROOM'S OWNER (any signed-in device of theirs that is not a sandbox, console included):
  POST   /v2/rooms/:id/invites          { expiresInHours? } → 201 RoomInvite. 400 bad_invite, 403 not_owner /
                                         sandbox_device, 404 not_found, 409 room_ended, 429 rate_limited (30 an hour).
  DELETE /v2/rooms/:id/invites/:token   → 204, also for a token unknown or expired (idempotent). 403 not_owner,
                                         404 not_found (the room), 409 room_ended.

ANY SIGNED-IN ACCOUNT (console included):
  GET    /v2/room-invites/:token        → 200 RoomInvitePreview. 404 not_found (unknown or revoked),
                                         410 invite_expired, 409 room_ended. Never lists the members.
  POST   /v2/room-invites/:token        { accept: true } → 200 RoomView (src/shared/rooms.ts). Not a sandbox
                                         (403 sandbox_device). The same rules as naming members: 400 guest_full.
                                         Idempotent for a member. 404 / 410 / 409 as above, 429 rate_limited
                                         (60 an hour).
*/

/** Where an invite link opens: the console's invite page. The token follows in the fragment. */
export const ROOM_INVITE_PAGE = 'https://console.cookrew.dev/invite'

/** An invite's token: 32–64 base64url characters (the registry mints 32 random bytes, 43 characters). */
export const ROOM_INVITE_TOKEN = /^[A-Za-z0-9_-]{32,64}$/

export const ROOM_INVITE_HOURS_DEFAULT = 24
export const ROOM_INVITE_HOURS_MIN = 1
export const ROOM_INVITE_HOURS_MAX = 168

/** What the owner is answered once, at minting: the only time the token is ever said. */
export interface RoomInvite {
  readonly token: string
  readonly url: string
  readonly expiresAt: number
}

/** What someone holding the link sees before they confirm. */
export interface RoomInvitePreview {
  readonly room: {
    readonly id: string
    readonly account: string
    readonly workspace: string
    readonly owner: string
  }
  readonly expiresAt: number
  /** True when the caller is in the room already: confirming changes nothing. */
  readonly alreadyMember?: boolean
}

export const isRoomInviteToken = (value: unknown): value is string => typeof value === 'string' && ROOM_INVITE_TOKEN.test(value)

/** The link for a token: the token in the fragment, and nothing in the query. */
export const roomInviteUrl = (token: string): string => `${ROOM_INVITE_PAGE}#${token}`

/** The token in a link (or in the fragment of the page that opened it); null when there is none. */
export function roomInviteTokenOf(link: string): string | null {
  const at = link.indexOf('#')
  const fragment = at >= 0 ? link.slice(at + 1) : link
  return isRoomInviteToken(fragment) ? fragment : null
}

/* ── parsers (untrusted input on every side) ─────────────────────────────── */

const isString = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

export function parseRoomInvite(raw: unknown): RoomInvite | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!isRoomInviteToken(o.token) || !isString(o.url, 512) || !isTime(o.expiresAt)) return null
  // The link must carry this very token, in its fragment and nowhere else.
  if (o.url.includes('?') || roomInviteTokenOf(o.url) !== o.token) return null
  return { token: o.token, url: o.url, expiresAt: o.expiresAt }
}

export function parseRoomInvitePreview(raw: unknown): RoomInvitePreview | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.room !== 'object' || o.room === null || !isTime(o.expiresAt)) return null
  const r = o.room as Record<string, unknown>
  if (!isString(r.id, 64) || !isString(r.account, 64) || !isString(r.workspace, 80) || !isString(r.owner, 64)) return null
  if (o.alreadyMember !== undefined && typeof o.alreadyMember !== 'boolean') return null
  return {
    room: { id: r.id, account: r.account, workspace: r.workspace, owner: r.owner },
    expiresAt: o.expiresAt,
    ...(o.alreadyMember === true ? { alreadyMember: true } : {})
  }
}
