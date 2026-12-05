import { memberMaySee, type CardKind } from './room-chat'

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * THE CARDS A ROOM'S MEMBER USES ON THE SANDBOX (Room UX v5 §3; owner
 * 2026-12-01: a Room is a shared sandbox where people and the agent get work
 * done). The answers of the card routes (shared/room-guest-routes.ts), and the
 * checks every side makes of them. The sandbox builds them
 * (main/room/room-cards.ts), the member's desktop reads them
 * (main/room/room-cards-client.ts), the member's window draws them (renderer
 * room-chat/MemberCards.tsx).
 *
 *   note     read and written by any member, its author recorded; a locked
 *            note and a secrets note stay closed (memberNoteAccess). No delete.
 *   browser  seen by any member while every tab is a plain public page
 *            (memberBrowserAccess); OPERATED only by its creator, or a member
 *            the creator granted (mayOperateBrowser). The sandbox's own
 *            account, which the room's agent runs as, is never gated.
 *
 * Pure: no I/O.
 */

/** Who asks, as the room's door let them in. */
export interface CardCaller {
  readonly role: 'owner' | 'guest'
  readonly username: string
}

export type MemberCard =
  | { readonly kind: 'agent'; readonly id: string; readonly name: string; readonly status: string }
  | {
      readonly kind: 'browser'
      readonly id: string
      readonly name: string
      readonly url: string
      readonly title: string
      /** The account that made the card. */
      readonly creator: string
      /** May the one who asked operate it now (creator, or granted)? */
      readonly operable: boolean
      /** Who the creator granted: sent to the owner only. */
      readonly grantees?: readonly string[]
    }
  | { readonly kind: 'note'; readonly id: string; readonly name: string; readonly lines: number; readonly author: string | null }

/** GET api/room/cards. */
export interface MemberCards {
  readonly workspace: string
  readonly cards: readonly MemberCard[]
}

/** GET api/room/cards/:id/thumb: the page's picture, base64, and when its pixels arrived. */
export interface MemberThumb {
  readonly type: 'image/png' | 'image/jpeg'
  readonly data: string
  readonly version: number
}

/** GET (and the answer to POST) api/room/cards/:id/note. */
export interface MemberNote {
  readonly id: string
  readonly name: string
  readonly content: string
  readonly author: string | null
}

/** GET (and the answer to POST) api/room/cards/:id/grants: the owner's. */
export interface MemberGrants {
  readonly cardId: string
  readonly creator: string
  readonly grantees: readonly string[]
}

/** The most of a note a member is sent, or may write, in characters. */
export const MEMBER_NOTE_MAX = 200_000
/** The most cards one answer lists. */
const CARDS_MAX = 200
const URL_MAX = 2048
/** The most a member types into a page at once (cast-input.ts · MAX_INSERT_TEXT). */
export const MEMBER_TYPE_MAX = 4096
/** One scroll step, in CSS px. */
const SCROLL_MAX = 5000

/* ── which browser card a member may see, and who may operate it ─────────── */

/** What the sandbox knows of one browser card's pages, for memberBrowserAccess. */
export interface BrowserCardFacts {
  /** Every tab's address, the active one included. */
  readonly urls: readonly string[]
}

export type BrowserRefusal = 'not_plain_web' | 'private_address'

/**
 * MAY A MEMBER SEE THIS BROWSER CARD (its name, address and picture)? While
 * every tab is a plain public web page: http or https, no user:password, not a
 * device address (screen://, window://, adb, vphone, cam… any scheme that is
 * not http(s)), not an IP literal, not a local name (localhost, *.local,
 * *.internal, a name with no dot) — so no Magpie page, no loopback admin, no
 * private-network console, nothing of the machine outside the room.
 */
export function memberBrowserAccess(facts: BrowserCardFacts): { readonly ok: true } | { readonly ok: false; readonly why: BrowserRefusal } {
  if (facts.urls.length === 0) return { ok: false, why: 'not_plain_web' }
  for (const url of facts.urls) {
    const verdict = memberAddress(url)
    if (verdict !== null) return { ok: false, why: verdict }
  }
  return { ok: true }
}

/** May a member send a page to this address? Null: a plain public web address; else why not. */
export function memberAddress(url: unknown): BrowserRefusal | null {
  return plainPublicWeb(url)
}

/**
 * MAY THIS CALLER OPERATE (navigate, press, type in) THIS BROWSER CARD? Its
 * creator may, and a member the creator granted; nobody else. The owner's
 * role is the sandbox's own account — the creator of every card a member did
 * not make, and what the room's agent runs as — and is never gated.
 */
export function mayOperateBrowser(facts: { readonly caller: CardCaller; readonly creator: string; readonly grantees: readonly string[] }): boolean {
  if (facts.caller.role === 'owner') return true
  if (facts.caller.username === facts.creator) return true
  return facts.grantees.includes(facts.caller.username)
}

/** The keys a member may press on a page: no shortcut, no function key. */
/**
 * The browser engine's word for a member's action main hands it (main/room/room-browse.ts ·
 * memberBrowser, renderer/room-browse-webview.ts): `[ROOM_BROWSE_COMMAND, cardId, action JSON]`,
 * taken only from main itself, never from an agent's terminal.
 */
export const ROOM_BROWSE_COMMAND = 'room-browse'

export const MEMBER_KEYS = ['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const
export type MemberKey = (typeof MEMBER_KEYS)[number]

/** One thing a member does to a page they may operate. A press is where on the picture, 0..1 of its width and height. */
export type MemberBrowse =
  | { readonly kind: 'navigate'; readonly url: string }
  | { readonly kind: 'click'; readonly x: number; readonly y: number }
  | { readonly kind: 'type'; readonly text: string }
  | { readonly kind: 'key'; readonly key: MemberKey }
  | { readonly kind: 'scroll'; readonly dy: number }

const fraction = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

/** A member's action, whole, or null. Where a page may go is memberAddress's question, asked apart. */
export function parseMemberBrowse(raw: unknown): MemberBrowse | null {
  if (!isRow(raw)) return null
  switch (raw.kind) {
    case 'navigate':
      return typeof raw.url === 'string' && raw.url.length > 0 && raw.url.length <= URL_MAX ? { kind: 'navigate', url: raw.url } : null
    case 'click':
      return fraction(raw.x) && fraction(raw.y) ? { kind: 'click', x: raw.x, y: raw.y } : null
    case 'type':
      return typeof raw.text === 'string' && raw.text.length > 0 && raw.text.length <= MEMBER_TYPE_MAX ? { kind: 'type', text: raw.text } : null
    case 'key':
      return MEMBER_KEYS.includes(raw.key as MemberKey) ? { kind: 'key', key: raw.key as MemberKey } : null
    case 'scroll':
      return typeof raw.dy === 'number' && Number.isFinite(raw.dy) && Math.abs(raw.dy) <= SCROLL_MAX ? { kind: 'scroll', dy: raw.dy } : null
    default:
      return null
  }
}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.home.arpa', '.corp', '.private', '.test', '.invalid']

/** Null for a plain public web address; else why not. */
function plainPublicWeb(raw: unknown): BrowserRefusal | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > URL_MAX) return 'not_plain_web'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'not_plain_web'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'not_plain_web'
  if (url.username !== '' || url.password !== '') return 'not_plain_web'
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  // Any IP literal at all (v4 in every spelling the URL parser normalises, v6 in brackets): no public page needs one,
  // and telling a public address from a private one by its digits is the guess this refuses to make.
  if (host.startsWith('[') || /^[0-9.]+$/.test(host) || /^0x/i.test(host)) return 'private_address'
  if (host === '' || host === 'localhost' || !host.includes('.')) return 'private_address'
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return 'private_address'
  return null
}

/* ── which note a member may read ─────────────────────────────────────────── */

/** What the sandbox knows of one note, for memberNoteAccess. */
export interface NoteCardFacts {
  readonly locked: boolean
  readonly name: string
  readonly customName: string | null
  readonly content: string
}

export type NoteRefusal = 'locked' | 'secrets'

/** The secrets note (main/secret-note.ts · SECRETS_NOTE_NAME), or any note carrying a sealed slot line (`🔒 name`). */
const SECRETS_NAME = 'secrets'
const SLOT_LINE = /^\s*🔒\s*\S/mu

/**
 * MAY A MEMBER READ AND WRITE THIS NOTE? Any note of the room's workspace,
 * unless it is locked or a secrets note (by its name, or by any sealed-slot
 * line in it); no otherwise (fail closed). Asked of a note's words before a
 * write as well as after, so no member makes a secrets note either.
 */
export function memberNoteAccess(facts: NoteCardFacts): { readonly ok: true } | { readonly ok: false; readonly why: NoteRefusal } {
  if (facts.locked !== false) return { ok: false, why: 'locked' }
  const names = [facts.name, facts.customName ?? ''].map((one) => one.trim().toLowerCase())
  if (names.includes(SECRETS_NAME) || SLOT_LINE.test(facts.content)) return { ok: false, why: 'secrets' }
  return { ok: true }
}

/** The words of a note a member writes: `{ content }`, at most MEMBER_NOTE_MAX characters. */
export function parseNoteWrite(raw: unknown): string | null {
  return isRow(raw) && typeof raw.content === 'string' && raw.content.length <= MEMBER_NOTE_MAX ? raw.content : null
}

/** A grant the owner sets: `{ username, on }`. */
export function parseGrant(raw: unknown): { readonly username: string; readonly on: boolean } | null {
  if (!isRow(raw) || typeof raw.on !== 'boolean' || typeof raw.username !== 'string' || !USERNAME.test(raw.username)) return null
  return { username: raw.username, on: raw.on }
}

/* ── parsers ──────────────────────────────────────────────────────────────── */

const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/
const USERNAME = /^[A-Za-z0-9_.-]{1,64}$/
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null)
const named = (value: unknown, max = 200): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null)

const parseCard = (raw: unknown): MemberCard | null => {
  if (!isRow(raw) || typeof raw.id !== 'string' || !CARD_ID.test(raw.id)) return null
  const name = named(raw.name)
  if (name === null) return null
  if (raw.kind === 'agent') return { kind: 'agent', id: raw.id, name, status: named(raw.status, 40) ?? 'unknown' }
  if (raw.kind === 'browser') {
    const grantees = usernames(raw.grantees)
    return {
      kind: 'browser',
      id: raw.id,
      name,
      url: text(raw.url, URL_MAX) ?? '',
      title: text(raw.title, 300) ?? '',
      creator: named(raw.creator, 64) ?? '',
      // Anything but a plain yes is a no: an older sandbox never says it.
      operable: raw.operable === true,
      ...(grantees !== null ? { grantees } : {})
    }
  }
  if (raw.kind === 'note') {
    const lines = typeof raw.lines === 'number' && Number.isSafeInteger(raw.lines) && raw.lines >= 0 ? raw.lines : 0
    return { kind: 'note', id: raw.id, name, lines, author: named(raw.author, 64) }
  }
  // A terminal, or any kind this build does not know: never drawn for a member.
  return null
}

const usernames = (value: unknown): readonly string[] | null =>
  Array.isArray(value) ? value.slice(0, CARDS_MAX).filter((one): one is string => typeof one === 'string' && USERNAME.test(one)) : null

/**
 * GET api/room/cards, checked. Whatever a sandbox sends, a member's window
 * draws only what memberMaySee allows: a terminal in the answer is dropped.
 */
export function parseMemberCards(raw: unknown): MemberCards | null {
  if (!isRow(raw) || !Array.isArray(raw.cards)) return null
  const cards = raw.cards.slice(0, CARDS_MAX).flatMap((one) => {
    const card = parseCard(one)
    return card !== null && memberMaySee(card.kind as CardKind) ? [card] : []
  })
  return { workspace: named(raw.workspace, 80) ?? 'room', cards }
}

export function parseMemberThumb(raw: unknown): MemberThumb | null {
  if (!isRow(raw)) return null
  if (raw.type !== 'image/png' && raw.type !== 'image/jpeg') return null
  if (typeof raw.data !== 'string' || raw.data === '' || !/^[A-Za-z0-9+/=]+$/.test(raw.data)) return null
  return { type: raw.type, data: raw.data, version: typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : 0 }
}

export function parseMemberNote(raw: unknown): MemberNote | null {
  if (!isRow(raw) || typeof raw.id !== 'string' || !CARD_ID.test(raw.id)) return null
  const name = named(raw.name)
  const content = text(raw.content, MEMBER_NOTE_MAX)
  return name === null || content === null ? null : { id: raw.id, name, content, author: named(raw.author, 64) }
}

export function parseMemberGrants(raw: unknown): MemberGrants | null {
  if (!isRow(raw) || typeof raw.cardId !== 'string' || !CARD_ID.test(raw.cardId)) return null
  const creator = named(raw.creator, 64)
  const grantees = usernames(raw.grantees)
  return creator === null || grantees === null ? null : { cardId: raw.cardId, creator, grantees }
}

/** The picture as an address an <img> can show. */
export const thumbSrc = (thumb: MemberThumb): string => `data:${thumb.type};base64,${thumb.data}`
