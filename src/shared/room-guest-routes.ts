/**
 * EVERY ROUTE A ROOM'S MEMBER MAY REACH ON THE ONE SANDBOX THEY WERE INVITED TO
 * (Room UX v5 §3, owner-approved 2026-11-30; narrowed by the security reviews
 * of c007389c, c0718e8c and 3cd47226): the room's chat, the cards list, a note
 * the owner opened to members (read only), and the picture of a browser card
 * the owner opened to members.
 *
 * NO NOTE WRITTEN BY A GUEST. A note sits on the canvas of an agent that runs
 * with every tool the sandbox's account has, and that agent reads notes: a
 * guest's words in one are instructions it may follow. Until the agent can be
 * held to less, there is no route for a guest to write one. Nothing else of the
 * machine: no terminal, no LIVE, no files, no diff but the room's, no
 * settings, no secrets, no sealed session.
 *
 * NO BROWSER ACTION FOR A GUEST. Going to an address, pressing or typing in a
 * card's page makes that page (a Chrome on the sandbox, with the owner's saved
 * logins) fetch whatever the page then asks for, and this app's browser has no
 * network boundary it could hold a guest to: Chrome resolves names itself (DNS
 * rebinding), and loopback, private and link-local addresses are all one hop
 * away. Until such a boundary exists, there is no route for it here at all.
 *
 * ONE TABLE, FOUR READERS, so they can never disagree:
 *   the relay        (relay/src/canvas-policy.ts · isGuestRoute) refuses any
 *                    other route of a guest's exchange with a 404, before the
 *                    machine is asked;
 *   the guest gate   (main/room/guest-gate.ts) admits a pass for these only;
 *   the room's door  (main/room/routes.ts) answers these and 403s the rest;
 *   the guest client (main/room/guest-client.ts) sends nothing else.
 *
 * Card routes live under `api/room/cards/…` on purpose: a request carrying a
 * guest pass is answered by the room's door and nowhere else (no owner route
 * ever reads a guest pass), so a member reaches a card only through code that
 * asks memberMaySee first. The owner's own card routes are not opened to
 * anyone by this list.
 *
 * Every pattern is anchored and its card id is plain (no `.`, no `%`), so no
 * `..`, encoded segment or trailing extra can ride through. Pure: no I/O.
 */

export type GuestRouteName =
  | 'room'
  | 'messages'
  | 'post'
  | 'stream'
  | 'diff'
  | 'cards'
  | 'thumb'
  | 'note'

export interface GuestRoute {
  readonly name: GuestRouteName
  readonly method: 'GET' | 'POST'
  /** The machine's path without its leading slash, query included. */
  readonly pattern: RegExp
}

/** A card id as a machine mints it (randomUUID, or a plain slug). */
const CARD = '([A-Za-z0-9_-]{1,128})'
/** `?after=12&limit=50`: plain words only, and only where a page is read. */
const QUERY = '(?:\\?[A-Za-z0-9_=&-]{0,200})?'

export const GUEST_ROUTES: readonly GuestRoute[] = [
  { name: 'room', method: 'GET', pattern: /^api\/room$/ },
  { name: 'messages', method: 'GET', pattern: new RegExp(`^api/room/messages${QUERY}$`) },
  { name: 'post', method: 'POST', pattern: /^api\/room\/messages$/ },
  { name: 'stream', method: 'GET', pattern: new RegExp(`^api/room/stream${QUERY}$`) },
  // The room's own diff: the workspace it works on, as the agent's answers show it. No other diff, no file.
  { name: 'diff', method: 'GET', pattern: /^api\/room\/diff$/ },
  { name: 'cards', method: 'GET', pattern: /^api\/room\/cards$/ },
  { name: 'thumb', method: 'GET', pattern: new RegExp(`^api/room/cards/${CARD}/thumb$`) },
  { name: 'note', method: 'GET', pattern: new RegExp(`^api/room/cards/${CARD}/note$`) }
]

export interface GuestRouteHit {
  readonly name: GuestRouteName
  /** The card the route names; null for the room's own routes. */
  readonly cardId: string | null
}

/** Which guest route this is, or null for anything a guest may not reach. `route` has no leading slash. */
export function guestRouteOf(method: string, route: string): GuestRouteHit | null {
  const verb = method.toUpperCase()
  for (const one of GUEST_ROUTES) {
    if (one.method !== verb) continue
    const found = one.pattern.exec(route)
    if (found !== null) return { name: one.name, cardId: found[1] ?? null }
  }
  return null
}

/** May a guest's request carry this method and route? `route` is the machine's path without its leading slash, query included. */
export const isGuestRoute = (method: string, route: string): boolean => guestRouteOf(method, route) !== null

/** The same question of a machine path as a request line names it (`/api/room/cards?…`). */
export const isGuestPath = (method: string, pathWithQuery: string): boolean =>
  pathWithQuery.startsWith('/') && isGuestRoute(method, pathWithQuery.slice(1))
