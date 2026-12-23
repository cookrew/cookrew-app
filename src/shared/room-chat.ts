import { parseRoomMessage, roomPromptLine, withoutRoomContext, type RoomMessage } from './room'

/**
 * THE ROOM, INSIDE THE AGENT CARD'S CHAT (Room UX v5, 2026-11-30): no chat
 * window of its own. A shared card's CHAT is one timeline of the agent's turns
 * and the room's chat lines; its header carries the members and Share; its
 * composer sends the owner's words as a turn and a member's as a line (or, with
 * `@agent`, as an ask that becomes a turn).
 *
 * Pure: read by main (room/room-chat.ts), the remote api and the renderer.
 */

export type ChatRole = 'owner' | 'member'

export interface ChatMember {
  readonly username: string
  readonly role: 'owner' | 'member'
}

/** A shared card's room now, as every surface draws it. */
export interface ChatRoomNow {
  /** This account's place in the room. */
  readonly role: ChatRole
  /** The registry's room id (shared/rooms.ts); null where it is not known (a machine's own page). */
  readonly roomId: string | null
  /** The sandbox device the room lives on; null on that machine's own page (it is the machine in scope). */
  readonly deviceId: string | null
  /** The sandbox's account: who owns the card. */
  readonly owner: string
  readonly workspace: string
  readonly state: 'open' | 'ended'
  readonly members: readonly ChatMember[]
  /** Usernames the sandbox saw in the last minute. */
  readonly present: readonly string[]
  /** The card whose CHAT is the room's; null when the sandbox does not say (an older build) or has no agent yet. */
  readonly cardId: string | null
  readonly agentName: string
  /** Room collaboration is on: members may `@agent` (main/room/room-collab.ts). False when the sandbox does not say. */
  readonly collab: boolean
}

/** The warning's version: turning collaboration on must name it (main/room/room-collab.ts). */
export const ROOM_COLLAB_ACK = 'room-collab/1'

/** The owner's view of the collaboration switch (GET/POST api/room/collab). */
export interface CollabNow {
  readonly consent: boolean
  readonly hosted: 'verified' | 'not_hosted' | 'unknown'
  readonly on: boolean
  /** On because the owner never set the switch on a Cookrew Cloud sandbox (main/room/room-collab.ts). */
  readonly byDefault: boolean
}

export function collabNowOf(body: unknown): CollabNow | null {
  if (!isRow(body) || typeof body.consent !== 'boolean' || typeof body.on !== 'boolean') return null
  const hosted = body.hosted === 'verified' || body.hosted === 'not_hosted' ? body.hosted : 'unknown'
  // `on` is never more than both of its halves say.
  const on = body.on && body.consent && hosted === 'verified'
  return { consent: body.consent, hosted, on, byDefault: on && body.byDefault === true }
}

export type ChatError =
  | 'offline'
  | 'room_ended'
  | 'removed'
  | 'no_room'
  | 'busy'
  | 'bad_text'
  | 'full'
  | 'agent_owner_only'
  | 'unchecked'
  | 'failed'
  /** A browser card this member may watch but not operate: its creator has not granted them. */
  | 'not_granted'
  /** An address outside the room: not a plain public web page (shared/room-cards.ts · memberAddress). */
  | 'bad_address'

export type ChatAnswer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ChatError }

/** The room's info and the messages said so far, oldest first. */
export interface ChatRoomRead {
  readonly room: ChatRoomNow
  readonly messages: readonly RoomMessage[]
}

/**
 * A room this account is in, as the registry lists it (GET /v2/me/rooms): its
 * own sandbox's (`owner`, the owner alone included) or another account's
 * (`member`). The devices stop draws both: the owner's on its sandbox's card,
 * a member's on the Shared with you row.
 */
export interface RoomRow {
  readonly deviceId: string
  readonly roomId: string
  /** The sandbox's account. */
  readonly owner: string
  readonly workspace: string
  readonly state: 'open' | 'ended'
  readonly role: ChatRole
  /** The owner first, then the members. */
  readonly members: readonly ChatMember[]
}

/** Pushed by main to a watching window (`chat:event`). */
export interface ChatEvent {
  readonly deviceId: string
  readonly messages?: readonly RoomMessage[]
  readonly error?: ChatError
}

/** What a status from the sandbox's api/room (or the registry) means. Status 0: nothing answered. */
export function chatErrorOf(status: number, body: unknown): ChatError {
  const said = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
  if (status === 0) return 'offline'
  if (said === 'room_ended') return 'room_ended'
  if (said === 'agent_owner_only') return 'agent_owner_only'
  // cookrew.dev could not be asked about this member or this room: said as that, never as "removed".
  if (said === 'members_unknown' || said === 'room_state_unknown') return 'unchecked'
  if (said === 'guest_full') return 'full'
  if (said === 'not_granted') return 'not_granted'
  if (said === 'bad_address') return 'bad_address'
  if (said === 'offline') return 'offline'
  if (status === 401 || status === 403 || said === 'not_member') return 'removed'
  if (status === 404) return 'no_room'
  if (status === 429 || said === 'rate_limited') return 'busy'
  if (status === 400 || status === 413) return 'bad_text'
  if (status === 502 || status === 503 || status === 504) return 'offline'
  return 'failed'
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const name = (value: unknown, max = 64): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null)
const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * `GET api/room`, read the same from every build: a redesigned sandbox says
 * `member`, `present`, `state` and `cardId`; an older one says `guest` and none
 * of the rest. Null for anything that is not a room.
 */
export function chatRoomOf(raw: unknown, where: { readonly role: ChatRole; readonly roomId: string | null; readonly deviceId: string | null }): ChatRoomNow | null {
  if (!isRow(raw) || !Array.isArray(raw.members)) return null
  const owner = name(raw.owner)
  if (owner === null) return null
  const members = raw.members.slice(0, 64).flatMap((one): ChatMember[] => {
    if (!isRow(one)) return []
    const username = name(one.username)
    if (username === null) return []
    return [{ username, role: one.role === 'owner' ? 'owner' : 'member' }]
  })
  const agent = isRow(raw.agent) ? raw.agent : {}
  const present = Array.isArray(raw.present) ? [...new Set(raw.present.filter((one): one is string => name(one) !== null))].slice(0, 64) : []
  return {
    role: where.role,
    roomId: where.roomId,
    deviceId: where.deviceId,
    owner,
    workspace: name(raw.workspace, 80) ?? name(raw.name, 80) ?? 'room',
    state: raw.state === 'ended' ? 'ended' : 'open',
    members: members.some((one) => one.username === owner) ? members : [{ username: owner, role: 'owner' }, ...members],
    present,
    cardId: typeof raw.cardId === 'string' && CARD_ID.test(raw.cardId) ? raw.cardId : null,
    agentName: name(agent.name, 80) ?? 'agent',
    collab: isRow(raw.collab) && raw.collab.on === true
  }
}

/** `{ messages: [...] }`, every line checked; a bad one is dropped. */
export function chatMessagesOf(body: unknown): RoomMessage[] {
  const list = isRow(body) ? body.messages : undefined
  if (!Array.isArray(list)) return []
  return list.slice(0, 1000).flatMap((one) => {
    const message = parseRoomMessage(one)
    return message ? [message] : []
  })
}

/** The message a POST answered with, or null. */
export const sentMessageOf = (body: unknown): RoomMessage | null => (isRow(body) ? parseRoomMessage(body.message) : null)

/* ── the composer ──────────────────────────────────────────────────────────── */

/* ── what a member sees ────────────────────────────────────────────────────── */

export type CardKind = 'agent' | 'browser' | 'note' | 'terminal'

/**
 * THE ONE DECISION OF WHICH CARDS A MEMBER MAY SEE in a sandbox it does not own
 * (design §3): the agent (its CHAT), the browser and the notes. A terminal is
 * absent, not disabled, and so is LIVE on the agent: nothing to press that
 * would fail. Every side asks here: the sandbox before it lists or touches a
 * card for a member (main/room/room-cards.ts), the member's desktop before it
 * keeps a card it was sent (shared/room-cards.ts · parseMemberCards), and the
 * member's window before it draws one (room-chat/MemberRoomView.tsx).
 */
export function memberMaySee(kind: CardKind): boolean {
  return kind === 'agent' || kind === 'browser' || kind === 'note'
}

/**
 * A sandbox card's kind as a member would meet it. Every agent on a machine is
 * a terminal card; the ROOM's agent (the one whose CHAT is the room) is the
 * member's `agent`, and every other terminal stays a `terminal`: its turns and
 * its screen are the owner's (Room UX v5 §3; the owner's turns reach members
 * in a later lane, if ever).
 */
export function memberCardKind(card: { readonly kind: 'terminal' | 'browser' | 'note'; readonly id: string }, roomCardId: string | null): CardKind {
  if (card.kind === 'terminal') return roomCardId !== null && card.id === roomCardId ? 'agent' : 'terminal'
  return card.kind
}

/* ── the timeline ──────────────────────────────────────────────────────────── */

/**
 * Any prompt as a card's face says it (turn-view-model.ts): words under the
 * Room's line alone, anything else as it is. A room's ask is its lines as sent:
 * nothing in its text marks it, and nothing is read into it.
 */
export function promptAsSaid(prompt: string): string {
  return withoutRoomContext(prompt)
}

/** Re-exported for the renderer: the line form a trigger takes in a prompt. */
export { roomPromptLine }
