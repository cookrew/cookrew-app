/**
 * EVERY ROUTE A ROOM'S MEMBER MAY REACH ON THE ONE SANDBOX THEY WERE INVITED TO
 * (Room UX v5 §3; owner 2026-12-01: a Room is a shared sandbox where people and
 * the agent get work done): the room's chat, the cards list, a note read and
 * written (and a new one made), a browser card's picture, and a browser card
 * OPERATED — by its creator, or a member the creator granted (the door checks
 * that, shared/room-cards.ts · mayOperateBrowser; the route alone admits no one).
 *
 * And the room's canvas READ, as the owner's app draws it (MEMBER_VIEW_ROUTES,
 * owner 2026-12-10): its one workspace, each card's terminal as a picture.
 * Nothing else of the machine: nothing typed into a terminal or LIVE, no files,
 * no other workspace, no diff but the room's, no settings, no secrets, no
 * sealed session, no card deleted, no grant set (the owner's route,
 * `api/room/cards/:id/grants`, is not here).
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

/**
 * The header a member's every request carries its device key's proof in (shared/room.ts says its
 * form). Here, beside the table, so the relay names it for the console's preflight without reading
 * anything else of a room.
 */
export const GUEST_PROOF_HEADER = 'x-cookrew-guest-proof'

export type GuestRouteName =
  | 'room'
  | 'messages'
  | 'post'
  | 'stream'
  | 'diff'
  | 'cards'
  | 'thumb'
  | 'note'
  | 'note-write'
  | 'note-new'
  | 'browse'
  | 'view'
  | 'handoffs'
  | 'handback'
  | 'artifact'
  | 'artifact-file'
  | 'artifact-comment'
  | 'thread-post'
  | 'thread-status'

export interface GuestRoute {
  readonly name: GuestRouteName
  readonly method: 'GET' | 'POST'
  /** The machine's path without its leading slash, query included. */
  readonly pattern: RegExp
}

/** A card id as a machine mints it (randomUUID, or a plain slug). */
const CARD = '([A-Za-z0-9_-]{1,128})'
/** A feedback thread's id (shared/artifact-book.ts): its artifact's id, a dot, its own. */
const THREAD = '(a_[A-Za-z0-9]{6,32}\\.t[A-Za-z0-9]{4,16})'
/** `?after=12&limit=50`: plain words only, and only where a page is read. */
const QUERY = '(?:\\?[A-Za-z0-9_=&-]{0,200})?'

const ROOM_ROUTES: readonly GuestRoute[] = [
  { name: 'room', method: 'GET', pattern: /^api\/room$/ },
  { name: 'messages', method: 'GET', pattern: new RegExp(`^api/room/messages${QUERY}$`) },
  { name: 'post', method: 'POST', pattern: /^api\/room\/messages$/ },
  { name: 'stream', method: 'GET', pattern: new RegExp(`^api/room/stream${QUERY}$`) },
  // The room's own diff: the workspace it works on, as the agent's answers show it. No other diff, no file.
  { name: 'diff', method: 'GET', pattern: /^api\/room\/diff$/ },
  { name: 'cards', method: 'GET', pattern: /^api\/room\/cards$/ },
  { name: 'thumb', method: 'GET', pattern: new RegExp(`^api/room/cards/${CARD}/thumb$`) },
  { name: 'note', method: 'GET', pattern: new RegExp(`^api/room/cards/${CARD}/note$`) },
  // A note's words, replaced whole, and a new note made: { content }. Never a locked or secrets note.
  { name: 'note-write', method: 'POST', pattern: new RegExp(`^api/room/cards/${CARD}/note$`) },
  { name: 'note-new', method: 'POST', pattern: /^api\/room\/cards$/ },
  // A browser card operated: one action in the body (shared/room-cards.ts · MemberBrowse). Creator or grantee only.
  { name: 'browse', method: 'POST', pattern: new RegExp(`^api/room/cards/${CARD}/browse$`) },
  // Artifacts an agent of the room handed to people (main/room/room-artifacts.ts): the ones handed to the
  // caller, handing one back, an artifact's versions and threads, its bytes, a comment, a reply, a resolve.
  { name: 'handoffs', method: 'GET', pattern: /^api\/room\/handoffs$/ },
  { name: 'handback', method: 'POST', pattern: new RegExp(`^api/room/handoffs/${CARD}/handback$`) },
  { name: 'artifact', method: 'GET', pattern: new RegExp(`^api/room/artifacts/${CARD}$`) },
  { name: 'artifact-file', method: 'GET', pattern: new RegExp(`^api/room/artifacts/${CARD}/file(?:\\?stream=1)?$`) },
  { name: 'artifact-comment', method: 'POST', pattern: new RegExp(`^api/room/artifacts/${CARD}/threads$`) },
  { name: 'thread-post', method: 'POST', pattern: new RegExp(`^api/room/artifacts/threads/${THREAD}/posts$`) },
  { name: 'thread-status', method: 'POST', pattern: new RegExp(`^api/room/artifacts/threads/${THREAD}/status$`) }
]

/**
 * THE ROOM AS THE OWNER SEES IT, READ (owner 2026-12-10: 「所有room的界面包括agent
 * view/artifact界面，要做到一模一样」, the one limit being the LIVE terminal). A
 * member's app draws the room's workspace with the same views as the owner's:
 * its canvas, its live change stream, each card's terminal picture and turns,
 * the browsers' pictures. GET only, and each answered by the room's door as a
 * READ-ONLY caller scoped to the room's one workspace (routes.ts ·
 * memberViewOf): a node of another workspace is 404 there, a write is never
 * one of these, and nothing types into a terminal. The conversation is the
 * room's own (`post` above): a member's words reach the agent as the room's ask.
 */
const VIEW_QUERY = '(?:\\?[A-Za-z0-9_=&.%-]{0,200})?'

export const MEMBER_VIEW_ROUTES: readonly GuestRoute[] = [
  { name: 'view', method: 'GET', pattern: /^api\/workspace$/ },
  { name: 'view', method: 'GET', pattern: /^api\/workspaces$/ },
  { name: 'view', method: 'GET', pattern: /^api\/activity$/ },
  // Only the boot nonce rides a member's stream: no ?board=, ?route= (fleet-wide work at the owner's cost).
  { name: 'view', method: 'GET', pattern: /^api\/events(?:\?boot=[A-Za-z0-9_-]{1,64})?$/ },
  // The fleet feed the Agents view is drawn from, the room's workspace alone (fleet/member-fleet.ts).
  { name: 'view', method: 'GET', pattern: /^api\/fleet\/stream$/ },
  // A card's terminal as a picture and its turns: read, never typed into (no /raw, /input, /resize).
  { name: 'view', method: 'GET', pattern: new RegExp(`^api/terminal/${CARD}/stream(?:/open|/live)?${VIEW_QUERY}$`) },
  // The rail's rows as the opening gives them, further back: a page before a turn, never the whole list. A turn taken
  // back (/rewind), or whose transcript is gone, is a row here as it is there, and no block above.
  { name: 'view', method: 'GET', pattern: new RegExp(`^api/terminal/${CARD}/stream/index\\?before=[A-Za-z0-9_.%-]{1,200}(?:&limit=\\d{1,3})?$`) },
  { name: 'view', method: 'GET', pattern: new RegExp(`^api/terminal/${CARD}/(?:turns|trace|trace/index|latest)${VIEW_QUERY}$`) },
  { name: 'view', method: 'GET', pattern: new RegExp(`^api/terminal/${CARD}/trace/markers$`) },
]

/** Is this one of the member's reads of the room's workspace (MEMBER_VIEW_ROUTES)? `route` has no leading slash. */
export const isMemberViewRoute = (method: string, route: string): boolean =>
  method.toUpperCase() === 'GET' && MEMBER_VIEW_ROUTES.some((one) => one.pattern.test(route))

/** Every route a member may reach: the room's own, then its canvas read. */
export const GUEST_ROUTES: readonly GuestRoute[] = [...ROOM_ROUTES, ...MEMBER_VIEW_ROUTES]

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
