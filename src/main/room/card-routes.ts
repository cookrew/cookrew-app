import type http from 'node:http'
import { readJson, respondJson } from '../mobile-http'
import { guestRouteOf } from '../../shared/room-guest-routes'
import type { CardAnswer, RoomCards } from './room-cards'
import type { RoomService } from './room-service'
import type { RoomCaller } from './routes'

/**
 * THE MEMBER'S CARD ROUTES ON A SANDBOX (Room UX v5 §3), behind the same door
 * as the room's chat (routes.ts): the owner by pairing, a member by guest pass,
 * proof and the owner's list. Which routes these are is the one table
 * (shared/room-guest-routes.ts); what each card answers is room-cards.ts.
 *
 *   GET  /api/room/cards                 { workspace, cards }: agent, browsers, notes
 *   GET  /api/room/cards/:id/thumb       { type, data, version }: a browser's picture
 *   POST /api/room/cards/:id/navigate    { url }: http(s) only
 *   POST /api/room/cards/:id/click       { fx, fy }: a point of the picture, as fractions
 *   POST /api/room/cards/:id/type        { text, enter }: into what has focus
 *   GET  /api/room/cards/:id/note        { id, name, content }
 *   POST /api/room/cards/:id/note        { content }: the note's whole new body
 *
 * Reads stay open on an ended room; nothing is done on one (409 room_ended).
 */

/** A note of 200 000 characters, quoted: far under this. */
const BODY_MAX = 1024 * 1024

export const isCardPath = (pathname: string): boolean => pathname === '/api/room/cards' || pathname.startsWith('/api/room/cards/')

export async function handleCardRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: { readonly room: RoomService; readonly cards: RoomCards | null; readonly caller: () => Promise<RoomCaller | null> }
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase()
  // The path alone: no card route takes a query.
  const hit = url.search === '' ? guestRouteOf(method, url.pathname.slice(1)) : null
  if (hit === null || deps.cards === null) {
    respondJson(response, 404, { error: 'Not found' })
    return true
  }
  const caller = await deps.caller()
  if (caller === null) {
    respondJson(response, 401, { error: 'This room is for its members.' })
    return true
  }
  deps.room.seen(caller.username)
  const cards = deps.cards
  const card = hit.cardId ?? ''
  const answer = (said: CardAnswer): true => {
    respondJson(response, said.status, said.body)
    return true
  }
  if (hit.name === 'cards') return answer(cards.list())
  if (hit.name === 'thumb') return answer(await cards.thumb(card))
  if (hit.name === 'note') return answer(cards.note(card))
  if ((await deps.room.state()) === 'ended') return answer({ status: 409, body: { error: 'room_ended' } })
  let body: unknown
  try {
    body = await readJson<unknown>(request, BODY_MAX)
  } catch {
    return answer({ status: 400, body: { error: 'The request could not be read.' } })
  }
  if (hit.name === 'navigate') return answer(await cards.navigate(card, body, caller.username))
  if (hit.name === 'click') return answer(await cards.click(card, body, caller.username))
  if (hit.name === 'type') return answer(await cards.type(card, body, caller.username))
  if (hit.name === 'note-write') return answer(cards.writeNote(card, body, caller.username))
  return answer({ status: 404, body: { error: 'Not found' } })
}
