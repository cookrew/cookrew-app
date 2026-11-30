import { memberMaySee, type CardKind } from './room-chat'

/**
 * THE CARDS A ROOM'S MEMBER SEES ON THE SANDBOX (Room UX v5 §3, narrowed by the
 * security review of c007389c): the answers of the card routes
 * (shared/room-guest-routes.ts), and the checks every side makes of them. The
 * sandbox builds them (main/room/room-cards.ts), the member's desktop reads
 * them (main/room/room-cards-client.ts), the member's window draws them
 * (renderer room-chat/MemberCards.tsx).
 *
 * A note is READ, whole, and only one that passes memberNoteAccess; a member
 * writes none. A browser card is a PICTURE and nothing more, and only of a
 * card that passes memberBrowserAccess; a member never drives one (no route
 * for either: room-guest-routes.ts says why). Pure: no I/O.
 */

export type MemberCard =
  | { readonly kind: 'agent'; readonly id: string; readonly name: string; readonly status: string }
  | { readonly kind: 'browser'; readonly id: string; readonly name: string; readonly url: string; readonly title: string }
  | { readonly kind: 'note'; readonly id: string; readonly name: string; readonly lines: number }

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
}

/** The most of a note a member is sent, in characters. */
export const MEMBER_NOTE_MAX = 200_000
/** The most cards one answer lists. */
const CARDS_MAX = 200
const URL_MAX = 2048

/* ── which browser card a member may see ──────────────────────────────────── */

/**
 * What the sandbox knows of one browser card, for memberBrowserAccess. Every
 * fact a side cannot establish is given as its doubtful value, and doubt is a no.
 */
export interface BrowserCardFacts {
  /** Every tab's address, the active one included. */
  readonly urls: readonly string[]
  /** The owner opened this one card to the room's members, by hand. */
  readonly granted: boolean
  /** Whether the card's browser holds logins (cookies, a vault, a bearer): `unknown` unless proven `none`. */
  readonly credentials: 'none' | 'present' | 'unknown'
}

export type BrowserRefusal = 'not_granted' | 'not_plain_web' | 'private_address' | 'credentials'

/**
 * MAY A MEMBER SEE THIS BROWSER CARD (its name, address and picture)? Only when
 * every one of these holds, and NO otherwise (fail closed):
 *   · the owner opened this card to members, by hand (never by default);
 *   · every tab is a plain public web page: http or https, no user:password,
 *     not a device address (screen://, window://, adb, vphone, cam… any
 *     scheme that is not http(s)), not an IP literal, not a local name
 *     (localhost, *.local, *.internal, a name with no dot) — so no Magpie
 *     page, no loopback admin, no private-network console;
 *   · the card's browser is known to hold no logins.
 * Seeing is all it ever allows: a member drives no browser.
 */
export function memberBrowserAccess(facts: BrowserCardFacts): { readonly ok: true } | { readonly ok: false; readonly why: BrowserRefusal } {
  if (facts.granted !== true) return { ok: false, why: 'not_granted' }
  if (facts.urls.length === 0) return { ok: false, why: 'not_plain_web' }
  for (const url of facts.urls) {
    const verdict = plainPublicWeb(url)
    if (verdict !== null) return { ok: false, why: verdict }
  }
  if (facts.credentials !== 'none') return { ok: false, why: 'credentials' }
  return { ok: true }
}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.home.arpa', '.corp', '.private', '.test', '.invalid']

/** Null for a plain public web address; else why not. */
function plainPublicWeb(raw: string): BrowserRefusal | null {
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
  /**
   * The owner opened THIS note, in THIS workspace, to members, by hand. A
   * grant names the workspace it was given in, so a share that moves the room
   * to another workspace opens none of that workspace's notes.
   */
  readonly granted: boolean
  readonly locked: boolean
  readonly name: string
  readonly customName: string | null
  readonly content: string
}

export type NoteRefusal = 'not_granted' | 'locked' | 'secrets'

/** The secrets note (main/secret-note.ts · SECRETS_NOTE_NAME), or any note carrying a sealed slot line (`🔒 name`). */
const SECRETS_NAME = 'secrets'
const SLOT_LINE = /^\s*🔒\s*\S/mu

/**
 * MAY A MEMBER READ THIS NOTE? Only when the owner opened it, it is not
 * locked, and it is no secrets note (by its name, or by any sealed-slot line
 * in it); no otherwise (fail closed). Reading is all it allows.
 */
export function memberNoteAccess(facts: NoteCardFacts): { readonly ok: true } | { readonly ok: false; readonly why: NoteRefusal } {
  if (facts.locked !== false) return { ok: false, why: 'locked' }
  const names = [facts.name, facts.customName ?? ''].map((one) => one.trim().toLowerCase())
  if (names.includes(SECRETS_NAME) || SLOT_LINE.test(facts.content)) return { ok: false, why: 'secrets' }
  if (facts.granted !== true) return { ok: false, why: 'not_granted' }
  return { ok: true }
}

/* ── parsers ──────────────────────────────────────────────────────────────── */

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null)
const named = (value: unknown, max = 200): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null)

const parseCard = (raw: unknown): MemberCard | null => {
  if (!isRow(raw) || typeof raw.id !== 'string' || !CARD_ID.test(raw.id)) return null
  const name = named(raw.name)
  if (name === null) return null
  if (raw.kind === 'agent') return { kind: 'agent', id: raw.id, name, status: named(raw.status, 40) ?? 'unknown' }
  if (raw.kind === 'browser') return { kind: 'browser', id: raw.id, name, url: text(raw.url, URL_MAX) ?? '', title: text(raw.title, 300) ?? '' }
  if (raw.kind === 'note') return { kind: 'note', id: raw.id, name, lines: typeof raw.lines === 'number' && Number.isSafeInteger(raw.lines) && raw.lines >= 0 ? raw.lines : 0 }
  // A terminal, or any kind this build does not know: never drawn for a member.
  return null
}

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
  return name === null || content === null ? null : { id: raw.id, name, content }
}

/** The picture as an address an <img> can show. */
export const thumbSrc = (thumb: MemberThumb): string => `data:${thumb.type};base64,${thumb.data}`
