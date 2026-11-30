import { ROOM_USERNAME } from './room'
import { typedMembers } from './rooms'

/**
 * THE REGISTRY'S ROOM ROUTES, AS AN ANSWER BOTH SURFACES READ (shared/rooms.ts
 * describes the routes). The desktop's main process (account-v2.ts) and the
 * console (console/console-rooms.ts) each send the request their own way, then
 * turn its status and body into this one shape here, so a refusal is the same
 * word on both ends and the renderer says the same sentence for it.
 *
 * `error` is the registry's code (`not_owner`, `room_ended`…) or one of this
 * client's own (`offline`, `session-expired`, `bad_answer`); `usernames` are
 * the names an `unknown_user` refusal said nobody holds.
 */

export type RoomsWire<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string; readonly usernames?: readonly string[] }

/** A room id as the routes carry it in a path. */
export const ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/
export const isRoomId = (value: unknown): value is string => typeof value === 'string' && ROOM_ID.test(value)

/** The most members one PUT may name (the registry's own bound is `guest_full` at 20). */
export const ROOM_MEMBERS_MAX = 20

const CODE = /^[a-z][a-z0-9_-]{0,39}$/

const namesOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string' && ROOM_USERNAME.test(one)).slice(0, ROOM_MEMBERS_MAX) : []

/** What a registry answer means: its value parsed, or the refusal's code. Status 0 is "nothing answered". */
export function roomsWireOf<T>(status: number, body: unknown, parse: (body: unknown) => T | null): RoomsWire<T> {
  if (status === 0) return { ok: false, error: 'offline' }
  if (status >= 200 && status < 300) {
    const value = parse(status === 204 ? null : body)
    return value === null ? { ok: false, error: 'bad_answer' } : { ok: true, value }
  }
  const row = typeof body === 'object' && body !== null ? (body as { error?: unknown; usernames?: unknown }) : {}
  const said = typeof row.error === 'string' && CODE.test(row.error) ? row.error : null
  if (status === 401) return { ok: false, error: 'session-expired' }
  if (status === 429) return { ok: false, error: 'rate_limited' }
  const error = said ?? `http_${status}`
  const usernames = error === 'unknown_user' ? namesOf(row.usernames) : []
  return { ok: false, error, ...(usernames.length > 0 ? { usernames } : {}) }
}

/** A leave answers 204 with nothing: any 2xx is the room left. */
export const leftOf = (): true => true

/**
 * Members as a person typed them, or as a list: usernames, de-duplicated. Null
 * for anything else, for a name that is no username, and for more than 20
 * (typedMembers keeps the first 20; a longer list is refused here rather than
 * cut without a word).
 */
export function membersOf(typed: unknown): string[] | null {
  const line = typeof typed === 'string' ? typed : Array.isArray(typed) && typed.every((one) => typeof one === 'string') ? typed.join(' ') : null
  if (line === null || line.length > 4000) return null
  const typedCount = new Set(line.split(/[\s,]+/).map((one) => one.trim().replace(/^@/, '').toLowerCase()).filter((one) => one !== '')).size
  if (typedCount > ROOM_MEMBERS_MAX) return null
  const names = typedMembers(line)
  return names.every((one) => ROOM_USERNAME.test(one)) ? names : null
}
