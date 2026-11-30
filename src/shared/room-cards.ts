import { memberMaySee, type CardKind } from './room-chat'

/**
 * THE CARDS A ROOM'S MEMBER SEES ON THE SANDBOX (Room UX v5 §3): the answers
 * of the card routes (shared/room-guest-routes.ts), and the checks every side
 * makes of what is sent. The sandbox builds them (main/room/room-cards.ts), the
 * member's desktop reads them (main/room/room-cards-client.ts) and the member's
 * window draws them (renderer room-chat/MemberCards.tsx).
 *
 * A member's browser is a picture of the page and three things to do with it:
 * go to an address, press a point of the picture, type into what has focus.
 * A note is read and written whole. Pure: no I/O.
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

export type BrowserVerb = 'navigate' | 'click' | 'type'
export const BROWSER_VERBS: readonly BrowserVerb[] = ['navigate', 'click', 'type']

/** The most a member's address may hold. */
export const MEMBER_URL_MAX = 2048
/** The most one typing may carry. */
export const MEMBER_TYPE_MAX = 2000
/** The most a note written by a member may hold, in characters. */
export const MEMBER_NOTE_MAX = 200_000
/** The most cards one answer lists. */
const CARDS_MAX = 200

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null)
const named = (value: unknown, max = 200): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null)

/**
 * A web address a member may send a browser card to: http or https and
 * nothing else. Not `file:`, `javascript:`, `data:`, and not the device
 * addresses a card can be pointed at (`screen://`, `window://`, …), which
 * would hand the sandbox's own screen to a guest.
 */
export function memberUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const typed = raw.trim()
  if (typed === '' || typed.length > MEMBER_URL_MAX) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username !== '' || url.password !== '') return null
    return url.toString()
  } catch {
    return null
  }
}

/** Where on the picture a member pressed, as fractions of its width and height. */
export interface MemberPoint {
  readonly fx: number
  readonly fy: number
}

export function memberPoint(raw: unknown): MemberPoint | null {
  if (!isRow(raw)) return null
  const { fx, fy } = raw
  const fraction = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
  return fraction(fx) && fraction(fy) ? { fx, fy } : null
}

/** What a member typed, and whether Enter follows it. Control characters are dropped; at least one of the two. */
export interface MemberTyping {
  readonly text: string
  readonly enter: boolean
}

export function memberTyping(raw: unknown): MemberTyping | null {
  if (!isRow(raw)) return null
  const said = text(raw.text ?? '', MEMBER_TYPE_MAX)
  if (said === null) return null
  // eslint-disable-next-line no-control-regex
  const clean = said.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  const enter = raw.enter === true
  return clean === '' && !enter ? null : { text: clean, enter }
}

/** A note's new body from a member, or null. */
export function memberNoteBody(raw: unknown): string | null {
  return isRow(raw) ? text(raw.content, MEMBER_NOTE_MAX) : null
}

const parseCard = (raw: unknown): MemberCard | null => {
  if (!isRow(raw) || typeof raw.id !== 'string' || !CARD_ID.test(raw.id)) return null
  const name = named(raw.name)
  if (name === null) return null
  if (raw.kind === 'agent') return { kind: 'agent', id: raw.id, name, status: named(raw.status, 40) ?? 'unknown' }
  if (raw.kind === 'browser') return { kind: 'browser', id: raw.id, name, url: text(raw.url, MEMBER_URL_MAX) ?? '', title: text(raw.title, 300) ?? '' }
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
