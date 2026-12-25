import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RelayCaller } from '../../relay/src/gate'
import { APP_MACHINE_PREFIX, APP_ROOM_PASS_MS, appResourceFor, appRoomResourceFor, readAppClaims, webAppById, type AppAccessClaims, type WebApp } from '../../src/shared/app-access'
import { isMachineId } from '../../src/shared/machine-relay'
import { MCP_EDGE_CALLER } from './v2-canvas-relay'

/**
 * AN APP'S RESOURCE ON THE API HOST (shared/app-access.ts), `<api>/v2/apps/<id>/…`: what a signed-in
 * app of cookrew.dev/apps calls. Like a person's MCP endpoint (mcp-edge.ts), the work is done on
 * the person's own computers; this edge only:
 *
 *   - checks the token: this registry's signature, typ app-access, unexpired, its audience THIS
 *     app, and the sign-in it was allowed under still standing (signed out there, or "not me",
 *     and the app reaches nothing from the next request on);
 *   - GET  /v2/apps/<id>                      who is signed in, and their computers: name, online or not;
 *   - ANY  /v2/apps/<id>/m/<computer>/<route> carries the request to that computer's
 *     `api/apps/<id>/<route>` over the relay, as the person's caller for that one exchange.
 *
 * The token goes on to the computer unchanged, in Authorization: the computer is the resource
 * server and checks it again itself (src/main/app-board-remote.ts). Nothing is kept here.
 *
 * AN APP THAT SAYS SO (WebApp · rooms) ALSO REACHES THE SANDBOXES THE PERSON MAY ENTER: their own, and
 * one another person shares with them (the guest list on that sandbox's row, asked at EACH request, so
 * a member taken off the list is refused from the next one). A sandbox is not the person's computer:
 *   - it is never given the person's token. The edge signs a PASS in its place: the same person,
 *     its audience that one sandbox (appRoomResourceFor), alive a minute. Sent back to this
 *     edge, a pass is no token (wrong audience), so a sandbox learns nothing that opens anything else;
 *   - the request goes down the line of the sandbox's OWNER, to this app's own route and no other. The
 *     relay's table of what a room's guest may ask (shared/room-guest-routes.ts) is not consulted and
 *     not widened: nothing here is a guest's exchange to the relay;
 *   - one person holds at most ROOM_EXCHANGES_MAX exchanges into one sandbox at a time, counted here;
 *   - the sandbox checks the pass itself and asks the guest list again (src/main/app-table-remote.ts).
 *
 * ONE PAGE ORIGIN MAY CALL IT: the site's, where the apps are (api-host.ts answers its preflight).
 * The relay behind is told no origin at all, so its own rule for pages (the console's alone) is
 * not widened by this.
 */

export interface AppsEdgeDeps {
  readonly apiOrigin: string
  /** The site the apps are pages of: the one origin whose page may read an answer. */
  readonly site: string
  /** Does this registry's key sign the token? (identity.ts · signedHere) */
  readonly signedHere: (token: string) => boolean
  /** Does the sign-in a token was allowed under still stand for that person? */
  readonly sessionLive: (handle: string, session: string) => boolean
  /** The person's computers (not sandboxes), each online or not. */
  readonly machinesOf: (handle: string) => readonly { readonly id: string; readonly name: string; readonly online: boolean; readonly lastSeenAt: number | null }[]
  /** Carries an exchange to that machine over the relay (v2-canvas-relay.ts · handle). */
  /**
   * The sandboxes this person may enter NOW, each with the account whose line it is on: their own, and
   * every shared one whose guest list names them (v2-accounts.ts · guestRoomsOf). Absent: none.
   */
  readonly roomsOf?: (handle: string) => readonly { readonly id: string; readonly name: string; readonly online: boolean; readonly owner: string }[]
  /** Signs a pass for one sandbox (identity.ts · signAppAccess). Absent: no sandbox is reached. */
  readonly sign?: (claims: AppAccessClaims) => string
  readonly relay: (request: IncomingMessage, response: ServerResponse, parts: string[], url: URL) => boolean
  readonly now?: () => number
}

const PRIVATE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
/** A route on the computer: plain segments, nothing that climbs. */
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/

/**
 * HOW MANY EXCHANGES ONE PERSON HOLDS INTO ONE SANDBOX AT ONCE. They go down the owner's line and are
 * not a guest's to the relay, so the relay's own bounds for a room's guest do not count them: this one
 * does, here, so a member cannot fill the line the owner reaches their sandbox on.
 */
export const ROOM_EXCHANGES_MAX = 6
/** A pass is dated this far back, so a sandbox whose clock runs behind still reads it as begun. */
const PASS_BACKDATE_MS = 30_000
const held = new Map<string, number>()
/** Counts one exchange for its life; false when that person already holds the most into that sandbox. */
function holdRoom(key: string, response: ServerResponse): boolean {
  const count = held.get(key) ?? 0
  if (count >= ROOM_EXCHANGES_MAX) return false
  held.set(key, count + 1)
  response.once('close', () => {
    const left = (held.get(key) ?? 1) - 1
    if (left <= 0) held.delete(key)
    else held.set(key, left)
  })
  return true
}
/** A name for the pass that says nothing of the person's sign-in elsewhere: steady for one sandbox, different for the next. */
const veiled = (value: string, room: string): string => createHash('sha256').update(`${room}\n${value}`).digest('base64url').slice(0, 32)

/** The path prefix every app's resource begins with (api-host.ts reads it for the page origin rule). */
export const APPS_EDGE_PREFIX = '/v2/apps/'

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): true {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(status, { ...PRIVATE, ...headers, 'content-type': 'application/json; charset=utf-8', 'content-length': String(payload.byteLength) })
  response.end(payload)
  return true
}

/** The app's verified token claims on this request, or null. */
export function appEdgeClaims(deps: Pick<AppsEdgeDeps, 'apiOrigin' | 'signedHere' | 'sessionLive' | 'now'>, app: WebApp, authorization: string | undefined): AppAccessClaims | null {
  const token = /^Bearer ([A-Za-z0-9_.-]{20,4096})$/.exec(authorization ?? '')?.[1]
  if (!token || !deps.signedHere(token)) return null
  const claims = readAppClaims(token, { aud: appResourceFor(deps.apiOrigin, app.id), now: (deps.now ?? Date.now)() })
  if (claims === null || claims.app !== app.id || !claims.scopes.every((scope) => app.scopes.includes(scope))) return null
  return deps.sessionLive(claims.sub, claims.sid) ? claims : null
}

/** Answered it? False for every other path. */
export function handleAppsEdge(request: IncomingMessage, response: ServerResponse, url: URL, deps: AppsEdgeDeps): boolean {
  if (!url.pathname.startsWith(APPS_EDGE_PREFIX)) return false
  const [id, ...rest] = url.pathname.slice(APPS_EDGE_PREFIX.length).split('/')
  const method = (request.method ?? 'GET').toUpperCase()
  // A page's answer is readable by the site's pages alone; a caller that is no browser sends no Origin.
  const origin = request.headers.origin
  if (origin !== undefined && origin !== deps.site) return send(response, 403, { error: 'bad_origin' })
  const cors: Record<string, string> = origin === deps.site ? { 'access-control-allow-origin': deps.site, vary: 'origin' } : {}
  const app = webAppById(id)
  if (app === null) return send(response, 404, { error: 'not_found' }, cors)
  const claims = appEdgeClaims(deps, app, request.headers.authorization)
  if (claims === null) {
    // `at: 'edge'` tells the page this is its sign-in that ended, not a computer's own 401 carried back.
    return send(response, 401, { error: request.headers.authorization === undefined ? 'unauthorized' : 'invalid_token', at: 'edge' }, { ...cors, 'www-authenticate': 'Bearer' })
  }
  const machines = deps.machinesOf(claims.sub)
  const rooms = app.rooms === true && deps.sign !== undefined ? (deps.roomsOf?.(claims.sub) ?? []) : []
  if (rest.length === 0 || (rest.length === 1 && rest[0] === '')) {
    if (method !== 'GET') return send(response, 405, { error: 'method_not_allowed' }, { ...cors, allow: 'GET' })
    return send(response, 200, { app: app.id, username: claims.sub, scopes: claims.scopes, exp: claims.exp, machines, ...(app.rooms === true ? { rooms: rooms.map(({ id, name, online }) => ({ id, name, online })) } : {}) }, cors)
  }
  const [m, machineId, ...route] = rest
  if (m !== 'm' || !isMachineId(machineId) || route.length === 0 || route.length > 6 || !route.every((part) => SEGMENT.test(part))) return send(response, 404, { error: 'not_found' }, cors)
  const own = machines.find((one) => one.id === machineId)
  const room = own === undefined ? rooms.find((one) => one.id === machineId) : undefined
  const machine = own ?? room
  // Another person's computer, a sandbox the person is not a member of, and one that does not exist are the same answer.
  // `at: 'edge'` tells the page it is the person who is not let in, not a table that is gone on a computer they reach.
  if (machine === undefined) return send(response, 404, { error: 'not_found', at: 'edge' }, cors)
  if (!machine.online) return send(response, 503, { error: 'machine_offline', error_description: `${machine.name} is not online just now.` }, { ...cors, 'retry-after': '30' })
  if (room !== undefined && deps.sign !== undefined) {
    // A sandbox never holds the person's token: a pass for this one sandbox goes in its place.
    if (!holdRoom(`${claims.sub}\n${room.id}`, response)) return send(response, 429, { error: 'too_many_requests', at: 'edge' }, { ...cors, 'retry-after': '2' })
    const now = (deps.now ?? Date.now)()
    // The sandbox is told who asks and for which app, and neither the person's sign-in nor their connection as other computers know it.
    const pass = deps.sign({
      ...claims, cid: veiled(claims.cid, room.id), sid: veiled(claims.sid, room.id),
      aud: appRoomResourceFor(deps.apiOrigin, app.id, room.id), iat: now - PASS_BACKDATE_MS, exp: Math.min(claims.exp, now + APP_ROOM_PASS_MS)
    })
    request.headers.authorization = `Bearer ${pass}`
  }
  const caller: RelayCaller = {
    // The line it goes down is the sandbox owner's; who is asking is in the pass, which the sandbox reads.
    account: room?.owner ?? claims.sub,
    tokenDevice: machine.id,
    // Somebody else's sandbox is not told the person's connection as their own computers know it (the pass veils it too).
    device: { id: `app:${room === undefined ? claims.cid : veiled(claims.cid, room.id)}`, name: `${app.name} on the web` },
    machines: [machine.id]
  }
  Object.assign(request, { [MCP_EDGE_CALLER]: caller })
  // The relay answers pages of the console alone; this request's page was judged above, and is not the relay's to see.
  delete request.headers.origin
  for (const [name, value] of Object.entries(cors)) response.setHeader(name, value)
  const path = `${APP_MACHINE_PREFIX}/${app.id}/${route.join('/')}`.replace(/^\/+/, '')
  const target = new URL(`/api/m/${encodeURIComponent(machine.id)}/${path}${url.search}`, deps.apiOrigin)
  return deps.relay(request, response, ['api', 'm', machine.id, ...path.split('/')], target)
}
