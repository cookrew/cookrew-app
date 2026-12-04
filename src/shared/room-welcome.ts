/**
 * THE FIRST MINUTE IN A ROOM (2026-12-04). A member who had just joined said
 * "I don't know what to do here / it feels like I joined nothing": the Room
 * opened on a banner and an empty CHAT. So a member's first visit to a Room
 * opens on a short welcome in the Room's own surface (room-chat/RoomWelcome.tsx):
 * who shared it, who is here, and the two or three things to do, each a press
 * that does it. Dismissed, it is not shown again for that Room; a new Room
 * (a new id) shows its own.
 *
 * The owner is told the other way round: the shared card's CHAT says
 * "@pseudoyu joined the Room" (room-chat/RoomJoinedNotice.tsx) for whoever
 * is on the Room's list that this owner has not been told of yet.
 *
 * Nothing here changes who may do what: the steps say what memberMaySee and
 * the owner's collaboration switch already allow (shared/room-chat.ts).
 *
 * Pure: read by the desktop's member view and the console.
 */

import type { MemberCard } from './room-cards'

export const ROOM_WELCOME_COPY = {
  title: (owner: string): string => `@${owner} shared`,
  withYou: 'with you',
  here: 'Here:',
  dismiss: 'GOT IT',
  chatOwnerOnly: (owner: string): string => `Chat with the Room. Only @${owner} asks the agent.`,
  chatCollab: 'Chat with the Room. Start with @agent to ask the agent.',
  notesOpen: 'Read and write the shared notes.',
  notesNew: 'Start a note everyone here can read and write.',
  browserUse: 'You can use it: an address, a click, a line to type.',
  browserWatch: (owner: string): string => `Watch it live. @${owner} can let you use it.`,
  appLine: 'Chat, notes and browser open in the Cookrew app: Devices → Shared with you → OPEN.',
  appAction: 'GET THE APP',
  joined: (names: readonly string[], more: number): string =>
    `${names.length === 1 ? `@${names[0]}` : more > 0 ? `${names.map((one) => `@${one}`).join(', ')} and ${more} more` : `@${names[0]} and @${names[1]}`} joined the Room`
} as const

/** Where the Cookrew app is had: the site's own page. */
export const APP_PAGE_URL = 'https://cookrew.dev/'

export type WelcomeStepKind = 'chat' | 'notes' | 'browser' | 'app'

export interface WelcomeStep {
  readonly kind: WelcomeStepKind
  /** The button's word, as the app's buttons say theirs (NEW NOTE, SEND). */
  readonly action: string
  readonly line: string
  /** Typed into the CHAT's box when it is empty, for the chat step. */
  readonly prefill?: string
  /** A step that leaves the page: a link, not a press. */
  readonly href?: string
}

/** The things to do in a Room, as its cards and the owner's switch allow: chat, the notes, a browser if there is one. */
export function welcomeSteps(input: { readonly owner: string; readonly collab: boolean; readonly cards: readonly MemberCard[] }): WelcomeStep[] {
  const notes = input.cards.filter((card) => card.kind === 'note')
  const browsers = input.cards.filter((card): card is Extract<MemberCard, { kind: 'browser' }> => card.kind === 'browser')
  const chat: WelcomeStep = input.collab
    ? { kind: 'chat', action: 'SAY HELLO', line: ROOM_WELCOME_COPY.chatCollab, prefill: '@agent ' }
    : { kind: 'chat', action: 'SAY HELLO', line: ROOM_WELCOME_COPY.chatOwnerOnly(input.owner) }
  const note: WelcomeStep = notes.length > 0 ? { kind: 'notes', action: 'OPEN NOTES', line: ROOM_WELCOME_COPY.notesOpen } : { kind: 'notes', action: 'NEW NOTE', line: ROOM_WELCOME_COPY.notesNew }
  if (browsers.length === 0) return [chat, note]
  const usable = browsers.some((card) => card.operable)
  return [chat, note, { kind: 'browser', action: 'OPEN BROWSER', line: usable ? ROOM_WELCOME_COPY.browserUse : ROOM_WELCOME_COPY.browserWatch(browsers[0].creator || input.owner) }]
}

export interface HereOne {
  readonly username: string
  /** `@name`, or `you` for this account. */
  readonly label: string
  readonly owner: boolean
  readonly you: boolean
  /** Seen by the sandbox in the last minute. */
  readonly present: boolean
}

/** Who is in the Room: the owner first, then the members; `me` (when known) as you. */
export function whoIsHere(members: readonly { readonly username: string; readonly role: string }[], owner: string, me: string | null, present: readonly string[]): HereOne[] {
  const others = members.filter((one) => one.username !== owner).map((one) => one.username)
  return [owner, ...new Set(others)].map((username) => ({
    username,
    label: me !== null && username === me ? 'you' : `@${username}`,
    owner: username === owner,
    you: me !== null && username === me,
    present: present.includes(username)
  }))
}

/* ── seen: the welcome once per Room ─────────────────────────────────────── */

/** Where a page keeps the Rooms whose welcome it has dismissed (its own localStorage). */
export const WELCOME_SEEN_KEY = 'cookrew.room.welcomed'
/** The most Rooms remembered; the oldest go first. */
export const WELCOME_SEEN_MAX = 100

const seenList = (raw: string | null): string[] => {
  if (raw === null) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === 'string') : []
  } catch {
    return []
  }
}

export const welcomeSeen = (raw: string | null, roomId: string): boolean => seenList(raw).includes(roomId)

/** The stored list with this Room in it, newest last. */
export function markWelcomeSeen(raw: string | null, roomId: string): string {
  const held = seenList(raw)
  if (held.includes(roomId) && raw !== null) return raw
  return JSON.stringify([...held.filter((one) => one !== roomId), roomId].slice(-WELCOME_SEEN_MAX))
}

/* ── the owner's line: who joined ────────────────────────────────────────── */

/** Where the owner's page keeps, per shared card, the members it has been told of. */
export const JOINED_SEEN_KEY = 'cookrew.room.joined'
/** The most cards remembered; the oldest go first. */
export const JOINED_SEEN_MAX = 50
/** Names said in the line before "and N more". */
const JOINED_NAMED = 2

/** A shared card's Room as the owner's page knows it: its owner, its workspace, and the card. */
export const joinedKeyOf = (room: { readonly owner: string; readonly workspace: string; readonly cardId: string | null; readonly agentName: string }): string =>
  `${room.owner}/${room.workspace}/${room.cardId ?? room.agentName}`

/** The line for members this owner has not been told of, or null when there is none. */
export function joinedNotice(members: readonly { readonly username: string; readonly role: string }[], owner: string, seen: readonly string[]): { readonly names: readonly string[]; readonly text: string } | null {
  const names = [...new Set(members.filter((one) => one.role !== 'owner' && one.username !== owner && !seen.includes(one.username)).map((one) => one.username))]
  if (names.length === 0) return null
  const named = names.length <= JOINED_NAMED ? names : names.slice(0, JOINED_NAMED)
  return { names, text: ROOM_WELCOME_COPY.joined(named, names.length - named.length) }
}

const joinedMap = (raw: string | null): Record<string, string[]> => {
  if (raw === null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).flatMap(([key, value]) => (Array.isArray(value) ? [[key, value.filter((one): one is string => typeof one === 'string')]] : []))
    )
  } catch {
    return {}
  }
}

export const joinedSeen = (raw: string | null, key: string): readonly string[] => joinedMap(raw)[key] ?? []

/** The stored map with these members told of for this card, the newest card last. */
export function markJoinedSeen(raw: string | null, key: string, names: readonly string[]): string {
  const held = joinedMap(raw)
  const told = [...new Set([...(held[key] ?? []), ...names])]
  const rest = Object.entries(held).filter(([one]) => one !== key)
  return JSON.stringify(Object.fromEntries([...rest, [key, told]].slice(-JOINED_SEEN_MAX)))
}
