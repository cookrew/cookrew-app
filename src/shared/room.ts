/**
 * A ROOM ON A SANDBOX DEVICE (S6, 2026-11-29; the room as a place, 2026-11-30):
 * its members talk in one chat, and the sandbox's agent answers a line that
 * says `@agent` (owner decision C). shared/rooms.ts is the redesigned room —
 * its id, owner, members and ends — and these are the messages and the routes
 * every way in reads.
 *
 * Three readers of this file: the sandbox device that keeps the room
 * (main/room), the owner's desktop that reaches it through the machine call
 * path (shared/remote-machine-calls.ts), and a guest's desktop that reaches it
 * through the relay with a guest pass and a proof of its device key
 * (main/room/guest-client.ts).
 */

import { chatLine } from './room-log'
import { parseRoomTask, roomMessageId, roomWorkAgentsOf, type RoomTask, type RoomWorkAgent } from './room-work'

export type RoomRole = 'owner' | 'guest' | 'agent'

export interface RoomAuthor {
  readonly username: string
  readonly role: RoomRole
}

/** One line of chat.jsonl, and of every answer that lists messages. */
export interface RoomMessage {
  readonly id: number
  readonly at: number
  readonly author: RoomAuthor
  readonly text: string
  readonly thought?: true
  readonly replyTo?: number
  readonly task?: RoomTask
}

export interface RoomMember {
  readonly username: string
  readonly role: 'owner' | 'guest'
}

/**
 * `GET api/room`. The fields after `members` are the redesign's (shared/rooms.ts · RoomHere,
 * 2026-11-30): a sandbox built before it sends none of them, and a client reads them as absent.
 */
export interface RoomInfo {
  readonly name: string
  readonly owner: string
  readonly agent: { readonly name: string; readonly status: string }
  readonly members: readonly RoomMember[]
  /** The workspace the room works on (the same words as `name`). */
  readonly workspace?: string
  readonly state?: 'open' | 'ended'
  /** Members seen in the last 60 s, by username: the sandbox's own observation. */
  readonly present?: readonly string[]
  /** Who the agent is working for right now; null when idle. */
  readonly workingFor?: string | null
  /** The newest message, for a card's one line; null when nothing was said. */
  readonly last?: RoomMessage | null
  /**
   * The card the room's agent is (room-target.ts): the one card whose CHAT is the
   * room's conversation. Null before the agent exists; absent from a sandbox
   * built before the room moved into the card (2026-11-30).
   */
  readonly cardId?: string | null
  /**
   * Room collaboration (main/room/room-collab.ts): `on` only when the owner
   * turned it on AND the registry says this sandbox is hosted; members may
   * then `@agent`. Absent from a sandbox built before it: off.
   */
  readonly collab?: { readonly on: boolean; readonly hosted: string }
  readonly workAgents?: readonly RoomWorkAgent[]
}


/** What one message may hold. */
export const ROOM_TEXT_MAX = 4000
/** The most one page of messages carries. */
export const ROOM_PAGE_MAX = 200
/** Messages one author may post in a minute. */
export const ROOM_RATE_PER_MIN = 20
/** The most the diff tab carries. */
export const ROOM_DIFF_MAX = 1024 * 1024

/** The agent's name in the chat: the word a line says to ask it. */
export const AGENT_USERNAME = 'agent'
/** `@agent`, any case, as a word of its own: not `@agents`, not `me@agent.dev`. */
export const AGENT_MENTION = /(^|[^A-Za-z0-9_.@-])@agent(?![A-Za-z0-9_-])/i

export const mentionsAgent = (text: string): boolean => AGENT_MENTION.test(text)

/*
 * A room's ask carries the people's lines and nothing else (owner 2026-12-16:
 * 「只包含 users 输入 prompt 聊天，不用特殊说明」): no head names it the room's.
 * A card tells a room turn by its `room` mark instead — the ids of the room
 * messages its prompt carried (main/room/room-ask.ts, main/marks.ts).
 */
/** One line of a room prompt at most. */
export const ROOM_PROMPT_LINE_MAX = 2000

/**
 * THE ROOM, AS EVERY PROMPT TO ITS CARD SAYS IT (owner, 2026-12-04): asked from
 * his own composer "is pseudoyu in this conversation?", the room's agent said it
 * was a one-to-one session. One line names the Room, its members and who is
 * speaking: the owner's composer and reply box (renderer prompt/live-line.ts) and
 * the phone's /input and /ask (room-service.ts · ownerPrompt). One line, so it
 * rides in the same paste as the words and can never be a turn of its own. A
 * room's own ask no longer carries it (owner 2026-12-16): each of its lines says
 * who spoke it.
 */
export const ROOM_CONTEXT_HEAD = 'Room context: '

/** What the context line is made of: the room's workspace, its owner, and everyone in it. */
export interface RoomContextFacts {
  readonly workspace: string
  readonly owner: string
  readonly members: readonly { readonly username: string }[]
}

const CONTEXT_NAME = /^[A-Za-z0-9_.-]{1,64}$/
/** The most members named; a room holds 20. */
const CONTEXT_MEMBERS_MAX = 24
const CONTEXT_WORKSPACE_MAX = 80
/** The speaker comes first: a turn's index keeps only a prompt's first 120 characters (stream-index.ts · promptHeadOf). */
const SPEAKER_RE = /^Room context: @([A-Za-z0-9_.-]{1,64}) is speaking\b/

/** The owner first, then every other member once, names that cannot carry a line or a quote. */
function contextNames(facts: RoomContextFacts): string[] {
  const all = [facts.owner, ...facts.members.map((one) => one.username)].filter((one) => CONTEXT_NAME.test(one))
  return [...new Set(all)].slice(0, CONTEXT_MEMBERS_MAX)
}

/** Anyone in the room besides its owner. */
export const roomHasMembers = (facts: RoomContextFacts): boolean => contextNames(facts).some((one) => one !== facts.owner)

/** The context line, `speaker` speaking. */
export function roomContextLine(facts: RoomContextFacts, speaker: string): string {
  const workspace = facts.workspace
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/"/g, "'")
    .trim()
    .slice(0, CONTEXT_WORKSPACE_MAX)
  const owner = CONTEXT_NAME.test(facts.owner) ? facts.owner : 'owner'
  const members = contextNames(facts).map((one) => (one === facts.owner ? `@${one} (owner)` : `@${one}`))
  const who = CONTEXT_NAME.test(speaker) ? speaker : owner
  return `${ROOM_CONTEXT_HEAD}@${who} is speaking to you, the agent of the shared Room "${workspace || 'room'}" on @${owner}'s sandbox. Its members: ${members.join(', ')}.`
}

/** Who spoke, from a context line; null for any other line. */
export function roomContextSpeaker(line: string): string | null {
  return SPEAKER_RE.exec(line)?.[1] ?? null
}

/** A prompt without its leading context line: the words as they were said. */
export function withoutRoomContext(prompt: string): string {
  if (!prompt.startsWith(ROOM_CONTEXT_HEAD)) return prompt
  const at = prompt.indexOf('\n')
  return at === -1 ? '' : prompt.slice(at + 1)
}

/**
 * A message as a line of the agent's prompt, `user: words` — the group chat's own
 * shape (room-log.ts · chatLine), so one splitter reads both back: line breaks
 * become ` / ` (no member can start a line that reads `owner: …`) and every
 * control character is dropped (no escape sequence reaches the pane).
 */
export function roomPromptLine(message: Pick<RoomMessage, 'author' | 'text'>): string {
  const flat = message.text
    .replace(/\r\n|\r|\n/g, ' / ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .trim()
  const cut = flat.length > ROOM_PROMPT_LINE_MAX ? `${flat.slice(0, ROOM_PROMPT_LINE_MAX)}…` : flat
  return chatLine(message.author.username, cut)
}

/**
 * THE GUEST'S PROOF OF ITS DEVICE KEY, on every guest request: the pass says
 * which key (`jkt`), this header shows the key and a fresh signature by it.
 * `<unix-ms>.<base64url(public JWK JSON)>.<base64url(signature)>`, the
 * signature over `guestProofMessage(method, path, at)`.
 */
export { GUEST_PROOF_HEADER } from './room-guest-routes'
/** The relay's hint of who the guest is (the pass is the authority, never this). */
export const GUEST_HINT_HEADER = 'x-cookrew-guest'
/** How far a proof's clock may be from the machine's. */
export const GUEST_PROOF_WINDOW_MS = 60_000

/** What the guest's device signs: the method, the machine's own path with its query, and when. */
export const guestProofMessage = (method: string, path: string, at: number): string => `cookrew-guest/1 ${method.toUpperCase()} ${path} ${at}`

/*
 * The routes a guest may reach on the sandbox are one table, read by the relay,
 * the sandbox's door, the guest gate and the guest client alike:
 * shared/room-guest-routes.ts (Room UX v5: the room's chat and the member's cards).
 */

/** A machine path under `/api/room`: the room's own mount on the sandbox (the owner's way in included). */
export const isRoomPath = (pathname: string): boolean => pathname === '/api/room' || pathname.startsWith('/api/room/')

/** A cookrew.dev username (v2-call-token.ts · V2_USERNAME, restated for the renderer). */
export const ROOM_USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const ROLES: readonly RoomRole[] = ['owner', 'guest', 'agent']

export function parseRoomMessage(raw: unknown): RoomMessage | null {
  if (!isRow(raw) || !isRow(raw.author)) return null
  const { id, at, text } = raw
  const { username, role } = raw.author
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null
  if (typeof at !== 'number' || !Number.isFinite(at)) return null
  if (typeof text !== 'string' || text.length > ROOM_TEXT_MAX) return null
  if (typeof username !== 'string' || username.length === 0 || username.length > 64) return null
  if (!ROLES.includes(role as RoomRole)) return null
  const task = parseRoomTask(raw.task)
  return { id, at, author: { username, role: role as RoomRole }, text,
    ...(raw.thought === true ? { thought: true } : {}),
    ...(roomMessageId(raw.replyTo) && raw.replyTo < id ? { replyTo: raw.replyTo } : {}),
    ...(task === null ? {} : { task })
  }
}

export function parseRoomInfo(raw: unknown): RoomInfo | null {
  if (!isRow(raw) || !isRow(raw.agent) || !Array.isArray(raw.members)) return null
  if (typeof raw.name !== 'string' || typeof raw.owner !== 'string') return null
  const members = raw.members.flatMap((one): RoomMember[] =>
    isRow(one) && typeof one.username === 'string' && (one.role === 'owner' || one.role === 'guest') ? [{ username: one.username, role: one.role }] : []
  )
  const workAgents = roomWorkAgentsOf(raw.workAgents)
  return {
    ...(workAgents === undefined ? {} : { workAgents }),
    name: raw.name,
    owner: raw.owner,
    agent: { name: typeof raw.agent.name === 'string' ? raw.agent.name : AGENT_USERNAME, status: typeof raw.agent.status === 'string' ? raw.agent.status : 'unknown' },
    members
  }
}
