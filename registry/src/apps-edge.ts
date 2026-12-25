import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RelayCaller } from '../../relay/src/gate'
import { APP_MACHINE_PREFIX, appResourceFor, readAppClaims, webAppById, type AppAccessClaims, type WebApp } from '../../src/shared/app-access'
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
  readonly relay: (request: IncomingMessage, response: ServerResponse, parts: string[], url: URL) => boolean
  readonly now?: () => number
}

const PRIVATE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
/** A route on the computer: plain segments, nothing that climbs. */
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/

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
  if (rest.length === 0 || (rest.length === 1 && rest[0] === '')) {
    if (method !== 'GET') return send(response, 405, { error: 'method_not_allowed' }, { ...cors, allow: 'GET' })
    return send(response, 200, { app: app.id, username: claims.sub, scopes: claims.scopes, exp: claims.exp, machines }, cors)
  }
  const [m, machineId, ...route] = rest
  if (m !== 'm' || !isMachineId(machineId) || route.length === 0 || route.length > 6 || !route.every((part) => SEGMENT.test(part))) return send(response, 404, { error: 'not_found' }, cors)
  const machine = machines.find((one) => one.id === machineId)
  // Another person's computer and one that does not exist are the same answer.
  if (machine === undefined) return send(response, 404, { error: 'not_found' }, cors)
  if (!machine.online) return send(response, 503, { error: 'machine_offline', error_description: `${machine.name} is not online just now.` }, { ...cors, 'retry-after': '30' })
  const caller: RelayCaller = {
    account: claims.sub,
    tokenDevice: machine.id,
    device: { id: `app:${claims.cid}`, name: `${app.name} on the web` },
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
