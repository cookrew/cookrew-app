import type http from 'node:http'
import { readJson, respondJson } from '../mobile-http'
import { guestRouteOf } from '../../shared/room-guest-routes'
import type { CardAnswer, RoomCards } from './room-cards'
import type { RoomService } from './room-service'
import type { RoomCaller } from './routes'

/**
 * THE MEMBER'S CARD ROUTES ON A SANDBOX (Room UX v5 §3, narrowed by the
 * security review of c007389c), behind the same door as the room's chat
 * (routes.ts): the owner by pairing, a member by guest pass, proof and the
 * owner's list. Which routes these are is the one table
 * (shared/room-guest-routes.ts); what each card answers is room-cards.ts.
 *
 *   GET  /api/room/cards             { workspace, cards }: the agent, the notes, an opened browser
 *   GET  /api/room/cards/:id/thumb   { type, data, version }: an opened browser's picture
 *   GET  /api/room/cards/:id/note    { id, name, content }
 *   POST /api/room/cards/:id/note    { content }: the note's whole new body
 *
 * FAIL CLOSED ON THE ROOM'S STATE. A picture is live, so it is shown only
 * while the room is known to be open; a note is written only then, by a
 * member the list was read for in the last 2 s. A room ended, or whose state
 * the registry has not said lately, keeps its list and notes to read and
 * changes nothing.
 */

/** A note of 200 000 characters, quoted: far under this. */
const BODY_MAX = 1024 * 1024

export const isCardPath = (pathname: string): boolean => pathname === '/api/room/cards' || pathname.startsWith('/api/room/cards/')

/** 409 for an ended room, 503 for one whose state is not known: either way, nothing live and nothing changed. */
async function stateRefusal(room: RoomService): Promise<CardAnswer | null> {
  const state = await room.stateKnown().catch(() => null)
  if (state === null) return { status: 503, body: { error: 'room_state_unknown' } }
  return state === 'ended' ? { status: 409, body: { error: 'room_ended' } } : null
}

export async function handleCardRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: { readonly room: RoomService; readonly cards: RoomCards | null; readonly caller: (options?: { readonly fresh?: boolean }) => Promise<RoomCaller | null> }
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase()
  // The path alone: no card route takes a query.
  const hit = url.search === '' ? guestRouteOf(method, url.pathname.slice(1)) : null
  if (hit === null || deps.cards === null) {
    respondJson(response, 404, { error: 'Not found' })
    return true
  }
  const writes = hit.name === 'note-write'
  const caller = await deps.caller(writes ? { fresh: true } : undefined)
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
  if (hit.name === 'cards') return answer(cards.list(caller.username))
  if (hit.name === 'note') return answer(cards.note(card, caller.username))
  const refused = await stateRefusal(deps.room)
  if (refused !== null) return answer(refused)
  if (hit.name === 'thumb') return answer(await cards.thumb(card, caller.username))
  if (!writes) return answer({ status: 404, body: { error: 'Not found' } })
  let body: unknown
  try {
    body = await readJson<unknown>(request, BODY_MAX)
  } catch {
    return answer({ status: 400, body: { error: 'The request could not be read.' } })
  }
  return answer(cards.writeNote(card, body, caller.username))
}
