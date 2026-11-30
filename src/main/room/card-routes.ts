import type http from 'node:http'
import { readJson, respondJson } from '../mobile-http'
import { guestRouteOf, type GuestRouteName } from '../../shared/room-guest-routes'
import type { CardAnswer, RoomCards } from './room-cards'
import type { RoomService } from './room-service'
import { refusedCaller, stateRefusal, type RoomCallerAnswer } from './routes'

/**
 * THE CARD ROUTES ON A SANDBOX (Room UX v5 §3; owner 2026-12-01), behind the
 * same door as the room's chat (routes.ts): the owner by pairing, a member by
 * guest pass, proof and the owner's list. Which routes a member may reach is
 * the one table (shared/room-guest-routes.ts); what each card answers is
 * room-cards.ts.
 *
 *   GET  /api/room/cards               { workspace, cards }: the agent, notes, plain-web browsers
 *   POST /api/room/cards               { kind: 'note', content }: a new note, the caller its author
 *   GET  /api/room/cards/:id/thumb     { type, data, version }: a browser's picture
 *   GET  /api/room/cards/:id/note      { id, name, content, author }
 *   POST /api/room/cards/:id/note      { content }: the note's words, the caller its author
 *   POST /api/room/cards/:id/browse    one action (shared/room-cards.ts · MemberBrowse): creator or grantee
 *   GET  /api/room/cards/:id/grants    { cardId, creator, grantees }: the OWNER's only
 *   POST /api/room/cards/:id/grants    { username, on }: the OWNER's only (never in the guest table)
 *
 * EVERY CHANGE CHECKS AGAIN, on every call: the member's standing on a list
 * read in the last 2 s (a removed member is refused), the room's state as the
 * registry said it (ended: 409; unknown: 503; a fresh read for a note or a
 * grant, the last 30 s for a browser's press), and, for a browser, the grant as
 * it is on disk now. A picture is live too, so it is shown only while the room
 * is open.
 */

export const isCardPath = (pathname: string): boolean => pathname === '/api/room/cards' || pathname.startsWith('/api/room/cards/')

type CardRouteName = Extract<GuestRouteName, 'cards' | 'thumb' | 'note' | 'note-write' | 'note-new' | 'browse'> | 'grants' | 'grant'
const CARD_ROUTES: ReadonlySet<string> = new Set(['cards', 'thumb', 'note', 'note-write', 'note-new', 'browse'])
/** The owner's own card route: not in the guest table, so a guest never reaches it (routes.ts 403s it first). */
const GRANTS = /^api\/room\/cards\/([A-Za-z0-9_-]{1,128})\/grants$/
/** A note's words fit far under this (MEMBER_NOTE_MAX characters, as UTF-8). */
const NOTE_BODY_MAX = 1024 * 1024
const ACTION_BODY_MAX = 16 * 1024

function routeOf(method: string, route: string): { readonly name: CardRouteName; readonly cardId: string | null } | null {
  const hit = guestRouteOf(method, route)
  if (hit !== null) return CARD_ROUTES.has(hit.name) ? { name: hit.name as CardRouteName, cardId: hit.cardId } : null
  const grants = GRANTS.exec(route)
  if (grants === null) return null
  if (method === 'GET') return { name: 'grants', cardId: grants[1] }
  return method === 'POST' ? { name: 'grant', cardId: grants[1] } : null
}

export async function handleCardRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: { readonly room: RoomService; readonly cards: RoomCards | null; readonly caller: (options?: { readonly fresh?: boolean }) => Promise<RoomCallerAnswer> }
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase()
  // The path alone: no card route takes a query.
  const hit = url.search === '' ? routeOf(method, url.pathname.slice(1)) : null
  if (hit === null || deps.cards === null) {
    respondJson(response, 404, { error: 'Not found' })
    return true
  }
  const answer = (said: CardAnswer): true => {
    respondJson(response, said.status, said.body)
    return true
  }
  const changes = method === 'POST'
  // A change is decided on a member list read in the last 2 s: a removed member is refused here.
  const caller = await deps.caller(changes ? { fresh: true } : undefined)
  if (refusedCaller(response, caller) || caller === null || caller === 'unchecked') return true
  deps.room.seen(caller.username)
  const cards = deps.cards
  const card = hit.cardId ?? ''
  if (hit.name === 'cards') return answer(cards.list(caller))
  if (hit.name === 'note') return answer(cards.note(card, caller.username))
  if (hit.name === 'grants') return answer(cards.grants(card, caller))
  // A picture is live, and every change is made only in a room the registry said lately is open: a note or a grant on
  // a fresh read, a browser's press on the state read in the last 30 s (a read per click would load the registry).
  const fresh = changes && hit.name !== 'browse'
  const refused = await stateRefusal(deps.room, caller.role, fresh ? { refresh: true } : undefined)
  if (refused !== null) return answer(refused)
  if (hit.name === 'thumb') return answer(await cards.thumb(card, caller.username))
  let body: unknown
  try {
    body = await readJson<unknown>(request, hit.name === 'browse' || hit.name === 'grant' ? ACTION_BODY_MAX : NOTE_BODY_MAX)
  } catch {
    return answer({ status: 400, body: { error: 'The request could not be read.' } })
  }
  if (response.destroyed || response.writableEnded) return true
  if (hit.name === 'note-write') return answer(cards.writeNote(card, caller, body))
  if (hit.name === 'note-new') return answer(cards.newNote(caller, body))
  if (hit.name === 'browse') return answer(await cards.browse(card, caller, body))
  const members = (await deps.room.members.members()).filter((one) => one.role === 'guest').map((one) => one.username)
  return answer(cards.grant(card, caller, body, members))
}
