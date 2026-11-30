import type http from 'node:http'
import { respondJson } from '../mobile-http'
import { guestRouteOf } from '../../shared/room-guest-routes'
import type { CardAnswer, RoomCards } from './room-cards'
import type { RoomService } from './room-service'
import { refusedCaller, stateRefusal, type RoomCallerAnswer } from './routes'

/**
 * THE MEMBER'S CARD ROUTES ON A SANDBOX (Room UX v5 §3, narrowed by the
 * security reviews of c007389c, c0718e8c and 3cd47226), behind the same door
 * as the room's chat (routes.ts): the owner by pairing, a member by guest
 * pass, proof and the owner's list. Which routes these are is the one table
 * (shared/room-guest-routes.ts); what each card answers is room-cards.ts.
 *
 *   GET /api/room/cards             { workspace, cards }: the agent, opened notes, an opened browser
 *   GET /api/room/cards/:id/thumb   { type, data, version }: an opened browser's picture
 *   GET /api/room/cards/:id/note    { id, name, content }: an opened note
 *
 * Read only: no card is changed through here. A picture is live, so a member
 * is shown one only while the registry said lately that the room is open.
 */

export const isCardPath = (pathname: string): boolean => pathname === '/api/room/cards' || pathname.startsWith('/api/room/cards/')

export async function handleCardRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: { readonly room: RoomService; readonly cards: RoomCards | null; readonly caller: (options?: { readonly fresh?: boolean }) => Promise<RoomCallerAnswer> }
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase()
  // The path alone: no card route takes a query.
  const hit = url.search === '' ? guestRouteOf(method, url.pathname.slice(1)) : null
  if (hit === null || deps.cards === null || (hit.name !== 'cards' && hit.name !== 'thumb' && hit.name !== 'note')) {
    respondJson(response, 404, { error: 'Not found' })
    return true
  }
  const caller = await deps.caller()
  if (refusedCaller(response, caller) || caller === null || caller === 'unchecked') return true
  deps.room.seen(caller.username)
  const cards = deps.cards
  const card = hit.cardId ?? ''
  const answer = (said: CardAnswer): true => {
    respondJson(response, said.status, said.body)
    return true
  }
  if (hit.name === 'cards') return answer(cards.list(caller.username))
  if (hit.name === 'note') return answer(cards.note(card, caller.username))
  const refused = await stateRefusal(deps.room, caller.role)
  if (refused !== null) return answer(refused)
  return answer(await cards.thumb(card, caller.username))
}
