/**
 * A ROOM: the shared workspace on a sandbox, redesigned (owner 2026-11-30).
 *
 * The room is a PLACE, not a setting: it has an id, an owner (who manages
 * members), members, a workspace on the sandbox it belongs to, and a life that
 * ends with that sandbox. Today's per-device guest list becomes the member
 * list; today's "shared with me" becomes the same room seen from a member's
 * side. Both surfaces (desktop and console) draw it from these shapes.
 *
 * ONE ROOM PER SANDBOX for now: the workspace it works on is the one the
 * sandbox last shared in (`name`), and a sandbox whose shared folder changes
 * keeps its room and members; the name follows.
 *
 * Contract only: pure data and parsers, no I/O. Registry routes are described
 * in the block below; the sandbox's own room API (api/room…) is the runtime
 * path both the owner's devices and guests use.
 */

export const ROOM_ROLES = ['owner', 'member'] as const
export type RoomRole = (typeof ROOM_ROLES)[number]

export const ROOM_STATES = ['open', 'ended'] as const
export type RoomState = (typeof ROOM_STATES)[number]

export interface RoomMember {
  readonly username: string
  readonly role: RoomRole
}

/** What both surfaces list. `here` is true when this account is not the owner. */
export interface RoomView {
  readonly id: string
  /** The sandbox device the room lives on (the owner's account holds it). */
  readonly deviceId: string
  /** The account that owns the sandbox and hosts the room. */
  readonly account: string
  /** The room's name: the workspace it works on ("main"). */
  readonly workspace: string
  /** Whoever manages members right now: the sandbox's account, or a member it handed the room to. */
  readonly owner: string
  readonly members: readonly RoomMember[]
  readonly state: RoomState
  readonly createdAt: number
  /** When the sandbox ends (the room ends with it). */
  readonly endsAt: number
  /** The newest message's time, for "is anything happening"; 0 when nothing was said. */
  readonly lastMessageAt: number
}

/** The room's own answer on the sandbox (GET api/room): the same facts, plus what only it knows. */
export interface RoomHere {
  readonly id: string
  readonly workspace: string
  readonly owner: string
  readonly state: RoomState
  readonly members: readonly RoomMember[]
  /** Members seen in the last 60 s, by username (the sandbox's own observation, never client-supplied). */
  readonly present: readonly string[]
  /** Who the agent is working for right now; null when idle. */
  readonly workingFor: string | null
  readonly agent: { readonly name: string; readonly status: string }
}

/* ── registry routes (errors are { error, message } as everywhere in /v2) ───

USER, ANY SIGNED-IN DEVICE (console sessions included, through its allow-list):
  GET    /v2/me/rooms                  → 200 { rooms: RoomView[] }: every room this account owns or is a member
                                         of, newest activity first. `owner` is this account's own room list entry too.
  PUT    /v2/rooms/:id/members         { usernames: string[] } → 200 RoomView. CALLER MUST BE THE ROOM'S OWNER.
                                         400 bad_members / unknown_user / guest_full (limit 20), 403 not_owner,
                                         404 not_found, 409 room_ended.
  PUT    /v2/rooms/:id/owner           { username } → 200 RoomView. CALLER MUST BE THE CURRENT OWNER.
                                         The target must be a member. 400 not_member, 403 not_owner, 404 not_found,
                                         409 room_ended.
  DELETE /v2/rooms/:id/members/me      → 204. A member leaves. The OWNER may not: 409 owner_must_transfer
                                         (hand the room to someone, or end the sandbox).
  All three: 10 changes an hour per account, 429 rate_limited.

THE SANDBOX ITSELF (a device of the owning account, through the app's account client):
  · reads its room from the registry (id, owner, members) at most every 30 s, and at once when a guest request
    names a pass it has not seen;
  · the guest gate admits a username when it is a member (the owner is always admitted);
  · `owner` on the room decides who may change members — the sandbox only reads it.

THE REGISTRY DOES BY ITSELF:
  · a room is created when a sandbox's first workspace is shared in (POST /v2/provider/orders join, or an own
    sandbox's first share); `owner` starts as the sandbox's account;
  · the room ends when its sandbox device is revoked, its order ends, or the device is removed: state ended,
    members kept for the record, no further changes (409 room_ended);
  · an account's removal from the account takes it out of every room.
*/

/* ── parsers (untrusted input on every side) ─────────────────────────────── */

const isString = (v: unknown, max = 256): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

export function isRoomRole(v: unknown): v is RoomRole {
  return typeof v === 'string' && (ROOM_ROLES as readonly string[]).includes(v)
}

export function isRoomState(v: unknown): v is RoomState {
  return typeof v === 'string' && (ROOM_STATES as readonly string[]).includes(v)
}

const parseMember = (raw: unknown): RoomMember | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const m = raw as Record<string, unknown>
  return isString(m.username, 64) && isRoomRole(m.role) ? { username: m.username, role: m.role } : null
}

export function parseRoomView(raw: unknown): RoomView | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!isString(o.id, 64) || !isString(o.deviceId, 64) || !isString(o.account, 64) || !isString(o.workspace, 80)) return null
  if (!isString(o.owner, 64) || !isRoomState(o.state) || !isCount(o.createdAt) || !isCount(o.endsAt) || !isCount(o.lastMessageAt)) return null
  if (!Array.isArray(o.members) || o.members.length > 64) return null
  const members = o.members.map(parseMember)
  if (members.some((m) => m === null)) return null
  return {
    id: o.id,
    deviceId: o.deviceId,
    account: o.account,
    workspace: o.workspace,
    owner: o.owner,
    members: members as RoomMember[],
    state: o.state,
    createdAt: o.createdAt,
    endsAt: o.endsAt,
    lastMessageAt: o.lastMessageAt
  }
}

export function parseRoomViews(raw: unknown): RoomView[] | null {
  if (typeof raw !== 'object' || raw === null) return null
  const list = (raw as { rooms?: unknown }).rooms
  if (!Array.isArray(list) || list.length > 200) return null
  const rooms = list.map(parseRoomView)
  return rooms.some((r) => r === null) ? null : (rooms as RoomView[])
}

export function parseRoomHere(raw: unknown): RoomHere | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (!isString(o.id, 64) || !isString(o.workspace, 80) || !isString(o.owner, 64) || !isRoomState(o.state)) return null
  if (!Array.isArray(o.members) || o.members.length > 64) return null
  const members = o.members.map(parseMember)
  if (members.some((m) => m === null)) return null
  const present = Array.isArray(o.present) ? o.present.filter((p): p is string => isString(p, 64)) : []
  const agent = typeof o.agent === 'object' && o.agent !== null ? (o.agent as Record<string, unknown>) : {}
  return {
    id: o.id,
    workspace: o.workspace,
    owner: o.owner,
    state: o.state,
    members: members as RoomMember[],
    present,
    workingFor: isString(o.workingFor, 64) ? o.workingFor : null,
    agent: { name: isString(agent.name, 80) ? agent.name : 'agent', status: isString(agent.status, 40) ? agent.status : 'offline' }
  }
}

/** A members list typed by a person: usernames split on blanks and commas, de-duplicated, at most 20. */
export const typedMembers = (typed: string): string[] =>
  [...new Set(typed.split(/[\s,]+/).map((u) => u.trim().replace(/^@/, '').toLowerCase()).filter((u) => u !== ''))].slice(0, 20)
