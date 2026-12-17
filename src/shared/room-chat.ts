import { mentionsAgent, parseRoomMessage, roomContextSpeaker, roomPromptLine, withoutRoomContext, type RoomMessage } from './room'
import { chatLinesOf } from './room-log'
import { roomWorkAgentsOf, type RoomWorkAgent } from './room-work'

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
  readonly workAgents?: readonly RoomWorkAgent[]
  /** Who is signed in on this side, when the reader knows: decides which decisions are offered. */
  readonly me?: string
}

/** The warning's version: turning collaboration on must name it (main/room/room-collab.ts). */
export const ROOM_COLLAB_ACK = 'room-collab/1'

/** The owner's view of the collaboration switch (GET/POST api/room/collab). */
export interface CollabNow {
  readonly consent: boolean
  readonly hosted: 'verified' | 'not_hosted' | 'unknown'
  readonly on: boolean
}

export function collabNowOf(body: unknown): CollabNow | null {
  if (!isRow(body) || typeof body.consent !== 'boolean' || typeof body.on !== 'boolean') return null
  const hosted = body.hosted === 'verified' || body.hosted === 'not_hosted' ? body.hosted : 'unknown'
  // `on` is never more than both of its halves say.
  return { consent: body.consent, hosted, on: body.on && body.consent && hosted === 'verified' }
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
  | 'changed'
  | 'task_forbidden'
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

/** A member's room: the same row, `role: 'member'`. */
export type MemberRoomRow = RoomRow

/** No room on this sandbox yet: the registry opens it at the first workspace shared in. */
export const NO_ROOM_YET = 'This sandbox has no room yet. Share a workspace into it (Share into sandbox… on a workspace) and its room opens here.'

/** Pushed by main to a watching window (`chat:event`). */
export interface ChatEvent {
  readonly deviceId: string
  readonly messages?: readonly RoomMessage[]
  readonly error?: ChatError
}

/** Every state in the design (§5) as one sentence. */
export const ROOM_CHAT_COPY = {
  ended: 'This sandbox has ended.',
  offline: 'The sandbox is offline.',
  removed: (owner: string): string => `@${owner} removed you from this room.`,
  noRoom: 'This sandbox has no room.',
  busy: 'Too many messages. Wait a minute.',
  badText: 'That message cannot be sent: it is empty or too long.',
  full: 'This room is full (20).',
  failed: 'That did not work. Try again.',
  hint: 'Message the room…  @agent asks the agent',
  // THE TRUST BOUNDARY, as it is enforced (security reviews of c007389c and c0718e8c): only the owner asks the
  // agent (room-agent.ts, routes.ts), because the agent can do anything the sandbox's account can. Members chat
  // and use the notes; what the agent answers the owner in this room, they read.
  canDo: 'They can: chat in the room, read and write its notes, and watch its browsers; use a browser you let them use.',
  cannotDo:
    'They cannot ask the agent (only you do), see your terminal or LIVE, or reach your other machines or your account. They read what the agent answers you here, and it can read every file in this sandbox: ask it only what they may see.',
  memberLede: (owner: string): string =>
    `Shared with you by @${owner} — chat, read and write the notes, and watch the browsers here. @${owner} can let you use a browser; only @${owner} asks the agent.`,
  /** A member's standing or the room's state could not be checked with cookrew.dev: not a removal, and nothing said. */
  unchecked: 'The sandbox cannot check this room with cookrew.dev just now. Try again in a moment.',
  memberHint: 'Message the room…',
  /** A member's lede while the owner's collaboration is on (main/room/room-collab.ts). */
  memberLedeCollab: (owner: string): string =>
    `Shared with you by @${owner} — collaboration is on: @agent works for everyone here, with @${owner}'s sandbox, its files and its signed-in sessions. Everything on this card is shared with the room.`,
  collabTitle: 'Room collaboration',
  collabOff: 'Off: only you ask the agent; members chat.',
  collabOn: 'On: every member can @agent on this card.',
  /** Said, every line of it, before the owner can turn collaboration on. */
  collabWarning: [
    'Members can make the agent run any command this sandbox allows, read its files and any credentials on it, use the sessions it is signed in to, and spend its Cookrew Cloud credit.',
    "This card's history, and everything after, is shown to the room's members.",
    'Nothing here can stop what the agent reads from being repeated in the room or sent elsewhere.',
    'Turning it off stops new tasks only: it cannot undo code that ran or take back credentials it saw. If that matters, end the sandbox.'
  ],
  collabConfirm: 'I understand, and I want every member of this room to be able to use this agent.',
  collabNotHosted: 'Collaboration needs a Cookrew Cloud sandbox that cookrew.dev confirms as this room’s; this one is not, or cannot be checked just now.',
  collabRevoke: 'Turning it off stops new tasks; it cannot undo code that ran or take back credentials it saw. If that matters, end the sandbox.',
  agentOwnerOnly: (owner: string): string => `Only @${owner} can ask the agent in this room.`,
  browserViewOnly: (creator: string): string => `View only: @${creator} can let you use it.`,
  browserYours: 'You can use this browser.',
  notGranted: 'You can watch this browser, not use it: its maker has not let you.',
  badAddress: 'That address is outside this room: only plain web pages open here.',
  /** The owner's sheet: who may use each browser, one press per member. */
  grantsTitle: 'Who can use each browser',
  grantsNone: 'No browser here is shown to members yet.',
  inviteSoon: 'Invite link: coming with the next update.'
} as const

export function chatErrorSentence(error: ChatError, owner: string): string {
  switch (error) {
    case 'room_ended':
      return ROOM_CHAT_COPY.ended
    case 'offline':
      return ROOM_CHAT_COPY.offline
    case 'removed':
      return ROOM_CHAT_COPY.removed(owner)
    case 'no_room':
      return ROOM_CHAT_COPY.noRoom
    case 'busy':
      return ROOM_CHAT_COPY.busy
    case 'bad_text':
      return ROOM_CHAT_COPY.badText
    case 'full':
      return ROOM_CHAT_COPY.full
    case 'agent_owner_only':
      return ROOM_CHAT_COPY.agentOwnerOnly(owner)
    case 'unchecked':
      return ROOM_CHAT_COPY.unchecked
    case 'task_forbidden':
      return 'You do not have permission to act on this task.'
    case 'changed':
      return 'This task has changed. Check its latest status and try again.'
    case 'not_granted':
      return ROOM_CHAT_COPY.notGranted
    case 'bad_address':
      return ROOM_CHAT_COPY.badAddress
    default:
      return ROOM_CHAT_COPY.failed
  }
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
  if (said === 'task_forbidden' || said === 'not_yours' || said === 'sources_need_collaboration') return 'task_forbidden'
  if (said === 'agent_unknown' || said === 'task_unknown') return 'changed'
  if (said === 'revision_conflict' || said === 'request_conflict' || said === 'wrong_state') return 'changed'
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
  const workAgents = roomWorkAgentsOf(raw.workAgents)
  return {
    ...(workAgents === undefined ? {} : { workAgents }),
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

/** Messages merged by id, oldest first: a page and a pushed message may both bring one. */
export function mergeMessages(held: readonly RoomMessage[], more: readonly RoomMessage[]): readonly RoomMessage[] {
  if (more.length === 0) return held
  const byId = new Map(held.map((one) => [one.id, one]))
  for (const one of more) byId.set(one.id, one)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

/** Two letters for an avatar. */
export function initialsOf(username: string): string {
  const letters = username.replace(/^@/, '').replace(/[^a-z0-9]/gi, '')
  return (letters.slice(0, 2) || '?').toUpperCase()
}

/**
 * Is this the card whose CHAT is the room? The sandbox names it; an older
 * sandbox names only its agent, so the card of that name is.
 */
export function isRoomCard(room: ChatRoomNow, card: { readonly id: string; readonly name: string }): boolean {
  return room.cardId !== null ? room.cardId === card.id : room.agentName === card.name
}

/* ── the composer ──────────────────────────────────────────────────────────── */

/**
 * WHERE TYPED WORDS GO ON A SHARED CARD (design §1):
 *   turn  the owner's words: a turn of the agent, as on any card
 *   post  a member's words without `@agent`: a chat line everyone sees
 *   ask   a member's words with `@agent` (a word of its own): the room's ask, so the reply is a turn
 * A card that is no room's (`role` null) only ever takes turns.
 */
export type ComposerRoute = 'turn' | 'post' | 'ask'

export function composerRoute(role: ChatRole | null, text: string): ComposerRoute {
  if (role !== 'member') return 'turn'
  return mentionsAgent(text) ? 'ask' : 'post'
}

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

/** One position of the card's stream, as much as placing chat lines needs (the stream index has every one). */
export interface TimelineTurn {
  readonly identity: number
  readonly startedAt: number
  /** The prompt's first line (stream-index.ts · promptHeadOf): read only for words typed under the Room's context line. */
  readonly promptHead: string
  /** The marks ledger's `author`: the member who asked, through the room. */
  readonly author?: string
  /**
   * The marks ledger's `room` (main/room/room-ask.ts): the ids of the room messages the
   * prompt carried, oldest first, the one that asked last. Present: the room asked for
   * this turn. Nothing in the prompt's text says so (owner 2026-12-16).
   */
  readonly room?: readonly number[]
}

/** What a turn says of itself in a shared card's CHAT. */
export interface TurnRoomFacts {
  /** The small line on its prompt: `@mira asked` for a member, `@owner` for the owner's own. */
  readonly tag: string
  /** The room line that asked for it (the last it carried); null when not loaded here, or not the room's. */
  readonly trigger: RoomMessage | null
  /** True when the room asked for it (its `room` mark). */
  readonly fromRoom: boolean
  /** The room's messages its prompt carried and loaded here, oldest first: one bubble each. */
  readonly said: readonly RoomMessage[]
  /** How many lines its prompt carries (one a message); 0 when the room did not ask for it. */
  readonly lines: number
}

/** One bubble of a room turn's prompt: who said it and the words; `id` null when read from the prompt's line. */
export interface RoomBubble {
  readonly id: number | null
  readonly username: string
  readonly text: string
}

export interface RoomTimeline {
  /** Chat lines said before the first turn known here. */
  readonly before: readonly RoomMessage[]
  /** Chat lines said after a turn started and before the next one did, by that turn's identity. */
  readonly after: ReadonlyMap<number, readonly RoomMessage[]>
  readonly turns: ReadonlyMap<number, TurnRoomFacts>
}

/** One entry of the merged timeline, oldest first. */
export type TimelineEntry =
  | { readonly kind: 'turn'; readonly identity: number; readonly at: number; readonly facts: TurnRoomFacts }
  | { readonly kind: 'line'; readonly at: number; readonly message: RoomMessage }

/** The agent's own notices (room-agent.ts): not a reply any turn holds, so they stay lines. */
const AGENT_NOTICES: ReadonlySet<string> = new Set(['The agent is busy; try again in a moment', 'The agent could not answer just now.'])

/** Is this turn the room's? Its `room` mark says so; its prompt's text never does. */
export const isRoomTurn = (turn: Pick<TimelineTurn, 'room'>): boolean => (turn.room?.length ?? 0) > 0

/**
 * TURNS AND ROOM LINES, ONE TIMELINE, OLDEST FIRST.
 *
 *   · a chat line goes after the newest turn that started before it was said;
 *   · the lines a room turn carried (its `room` mark, by id) are the turn's own
 *     prompt, shown once, from the turn, one bubble each, the one that asked last;
 *   · the agent's answer is in the room too (room-agent.ts appends it): where the
 *     card's transcript is read (`transcript`), every agent line but its busy and
 *     failure notices is shown once, from its turn;
 *   · a turn the room did not ask for is the owner's: only the owner's own
 *     devices reach a card's prompt, and a member's ask always marks its author.
 */
export function roomTimeline(
  turns: readonly TimelineTurn[],
  messages: readonly RoomMessage[],
  options: { readonly owner: string; readonly transcript: boolean }
): RoomTimeline {
  const ordered = [...turns].sort((a, b) => a.identity - b.identity)
  const used = new Set<number>()
  const facts = new Map<number, TurnRoomFacts>()
  const byId = new Map(messages.map((one) => [one.id, one]))
  for (const turn of ordered) {
    const fromRoom = isRoomTurn(turn)
    const ids = fromRoom ? (turn.room ?? []) : []
    // The messages it carried, by id, each once: a person's, never the agent's (it is never in its own prompt).
    const said: RoomMessage[] = []
    for (const id of ids) {
      const one = byId.get(id)
      if (one === undefined || one.author.role === 'agent' || used.has(id)) continue
      used.add(id)
      said.push(one)
    }
    const last = said.at(-1)
    const trigger = last !== undefined && last.id === ids.at(-1) ? last : null
    // Words typed at the card under the Room's line say who spoke (shared/room.ts · roomContextLine).
    const speaker = fromRoom ? null : roomContextSpeaker(turn.promptHead)
    const who = turn.author ?? speaker ?? trigger?.author.username ?? options.owner
    facts.set(turn.identity, { tag: who === options.owner ? `@${who}` : `@${who} asked`, trigger, fromRoom, said, lines: ids.length })
  }
  const shown = messages.filter((one) => {
    if (used.has(one.id)) return false
    if (one.author.role === 'agent' && options.transcript) return AGENT_NOTICES.has(one.text)
    return true
  })
  const before: RoomMessage[] = []
  const after = new Map<number, RoomMessage[]>()
  for (const one of shown) {
    let host: TimelineTurn | null = null
    for (const turn of ordered) {
      if (turn.startedAt <= one.at) host = turn
      else break
    }
    if (host === null) before.push(one)
    else after.set(host.identity, [...(after.get(host.identity) ?? []), one])
  }
  return { before, after, turns: facts }
}

/** The same timeline as one list, oldest first (what tests and a flat reader walk). */
export function timelineEntries(turns: readonly TimelineTurn[], timeline: RoomTimeline): TimelineEntry[] {
  const ordered = [...turns].sort((a, b) => a.identity - b.identity)
  const entries: TimelineEntry[] = timeline.before.map((message) => ({ kind: 'line', at: message.at, message }))
  for (const turn of ordered) {
    const facts = timeline.turns.get(turn.identity)
    if (facts) entries.push({ kind: 'turn', identity: turn.identity, at: turn.startedAt, facts })
    for (const message of timeline.after.get(turn.identity) ?? []) entries.push({ kind: 'line', at: message.at, message })
  }
  return entries
}

/** Who a room prompt's lines may name: the owner first, then everyone who spoke in the room, once; never the agent. */
export function roomNames(messages: readonly RoomMessage[], owner: string): string[] {
  const all = [owner, ...messages.filter((one) => one.author.role !== 'agent').map((one) => one.author.username)].filter((one) => one !== '')
  return [...new Set(all)]
}

/**
 * A ROOM TURN'S PROMPT AS ITS BUBBLES (owner 2026-12-16: 「要把每句作为独立的气泡，
 * 而不是整合成一个 prompt」): the room's messages it carried, one bubble each, its
 * sender's name on it. Those not loaded here: its prompt's last `lines` lines, split
 * by the group chat's own splitter (room-log.ts · chatLinesOf) on the room's `names`;
 * lines it cannot split stay one bubble. Null for a turn the room did not ask for.
 */
export function roomBubbles(prompt: string, facts: TurnRoomFacts | undefined, names: readonly string[] = []): RoomBubble[] | null {
  if (facts === undefined || !facts.fromRoom || facts.lines === 0) return null
  if (facts.said.length === facts.lines) return facts.said.map((one) => ({ id: one.id, username: one.author.username, text: one.text }))
  const tail = prompt.split('\n').slice(-facts.lines).join('\n')
  const split = chatLinesOf(tail, names, 1)
  return split === null ? [{ id: null, username: '', text: tail }] : split.map((one) => ({ id: null, username: one.name, text: one.text }))
}

/** A room turn's title words: the line that asked, or its prompt's own last message; any other prompt's words, alone. */
export function shownRoomPrompt(prompt: string, facts: TurnRoomFacts | undefined, names: readonly string[] = []): string {
  if (facts?.trigger) return facts.trigger.text
  const bubbles = roomBubbles(prompt, facts, names)
  return bubbles?.at(-1)?.text ?? withoutRoomContext(prompt)
}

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
