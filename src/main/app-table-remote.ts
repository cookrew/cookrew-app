import type http from 'node:http'
import { createAppsHost, type TableActor } from '../../registry/src/apps-host'
import { readAppClaims, type AppAccessClaims } from '../shared/app-access'
import { isMachineId } from '../shared/machine-relay'

/**
 * THE GAME TABLES AN AGENT HOSTS ON THIS COMPUTER (owner 2026-12-25: 「游戏可以发布到cookrew.dev/app
 * 数据由主持人agent所在电脑、沙箱管理」). The game's page for people is an app of the site,
 * cookrew.dev/app/table (shared/app-access.ts); everything a table holds (who sits, what each name
 * alone sees, the actions waiting for the host) is kept HERE, on the computer the host agent runs
 * on, and nowhere on the way. The table itself is the one the registry's apps host always had
 * (registry/src/apps-host.ts, host-table.ts): this file gives it two doors and no others.
 *
 *   the local door   `/t/api/…` (and a table's rules, `/t/g/<id>/agents.txt`) on this computer's own Note server (loopback, note-site/server.mjs):
 *                    the host agent's script with its host key, and agent players with their seat
 *                    keys. No person is known there: nothing is opened or sat at through it.
 *   the web door     `/api/apps/table/api/…`, carried here by the registry's edge over the relay
 *                    (registry/src/apps-edge.ts). Like the person's coboard (app-board-remote.ts)
 *                    it is the resource server and checks everything again itself: the request
 *                    came DOWN THE RELAY, its token is signed by the registry, for this app, for
 *                    THIS computer's person, unexpired. That person acts as `@handle`.
 *
 * IN A SANDBOX the web door also seats the room's members (owner 2026-12-25: friends come in through
 * the room). The edge never sends a sandbox anybody's own token: it signs a PASS whose audience is
 * this one computer (`<resource>/m/<this computer's id>`, a minute long), naming who asks. Such a pass
 * is taken for this computer's person, or for somebody on the room's guest list as this sandbox reads
 * it itself (`guest`, at most 30 s old; no list, no guest). No other computer has a `guest` to ask, so
 * a pass seats nobody but its person there.
 *
 * A table is opened by the person, for the fingerprint of a host key the agent made: the agent
 * never needs an account, and a table always stands under a person's name.
 */

export const APP_ID = 'table'
/** The web door's prefix on this computer (shared/app-access.ts · APP_MACHINE_PREFIX + the app). */
export const WEB_PREFIX = '/api/apps/table'
/** The local door's prefix on this computer's Note server. */
export const LOCAL_PREFIX = '/t'

/** What a person's page may ask: its tables, a host key's table, a table's view, its page, and to act and read their own. */
const WEB_ROUTE = /^\/api\/(?:tables|host\/[a-f0-9]{64}|g\/[a-z0-9]{12}(?:\/(?:op|mine|page))?)$/
/** What a script on this computer may ask: all of a table's API. Who it is, its key says. */
const LOCAL_ROUTE = /^\/api\/(?:host\/[a-f0-9]{64}|g\/[a-z0-9]{12}(?:\/(?:op|mine|stream|seats|host)(?:\/[A-Za-z0-9_%.-]{1,200})?)?)$/

export interface AppTableDeps {
  /** This computer's person (their handle), or null with no account. */
  readonly person: () => string | null
  /** The app's resource URL at the registry (app-access.ts · appResourceFor). */
  readonly resource: () => string
  /** Does the registry's key sign this token? */
  readonly signed: (token: string) => Promise<boolean>
  /** Did this request come down the relay (host-gate.ts · relayedRequest)? */
  readonly relayed: (request: http.IncomingMessage) => boolean
  /**
   * Is this handle on the guest list of the room this sandbox serves, as far as the registry's row says
   * now? Absent on every computer that is no sandbox: nobody but its person enters there.
   */
  readonly guest?: (handle: string) => Promise<boolean>
  /** Where the tables are kept on this computer. */
  readonly directory: string
  /** This computer's id among the person's devices, as the app's page names it; null before it has one. */
  readonly machine: () => string | null
  /** The app's page on the site: https://cookrew.dev/app/table */
  readonly page: string
  /** The local Note server's origin, as agents on this computer reach it. */
  readonly local: () => string
  readonly now?: () => number
}

function respond(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(payload.byteLength) })
  response.end(payload)
}

/** The claims of a request's token, checked; null for anything less. */
export async function appTableClaims(deps: Pick<AppTableDeps, 'person' | 'resource' | 'signed' | 'relayed' | 'machine' | 'guest' | 'now'>, request: http.IncomingMessage): Promise<AppAccessClaims | null> {
  if (!deps.relayed(request)) return null
  const token = /^Bearer ([A-Za-z0-9_.-]{20,4096})$/.exec(request.headers.authorization ?? '')?.[1]
  const handle = deps.person()
  if (!token || handle === null) return null
  const now = (deps.now ?? Date.now)()
  // The person's own token, as their own computer is sent it.
  const own = readAppClaims(token, { aud: deps.resource(), sub: handle, now })
  if (own !== null) return own.app === APP_ID && (await deps.signed(token)) ? own : null
  // A pass the edge signed for THIS computer (a sandbox is sent nothing else): its person, or a member of its room.
  const machine = deps.machine()
  if (machine === null || !isMachineId(machine)) return null
  const pass = readAppClaims(token, { aud: `${deps.resource()}/m/${machine}`, now })
  if (pass === null || pass.app !== APP_ID || pass.exp - pass.iat > ROOM_PASS_MAX_MS || !(await deps.signed(token))) return null
  if (pass.sub === handle) return pass
  return deps.guest !== undefined && (await deps.guest(pass.sub)) ? pass : null
}

/** How many tables one person may have open on this computer at once: each is one game an agent is hosting now. */
export const OPEN_TABLES_MAX = 6

/** A pass for one sandbox is a minute long, dated half a minute back (shared/app-access.ts · APP_ROOM_PASS_MS, apps-edge.ts); one that claims more is not the edge's. */
const ROOM_PASS_MAX_MS = 2 * 60_000

/** How old a room's guest list may be when it seats somebody: the room's own bound (room/room-members.ts · MEMBERS_CHECK_MS). */
export const GUEST_LIST_MS = 30_000

/**
 * THE ROOM'S GUEST LIST, FOR THE TABLES' DOOR: read from the registry's row for this sandbox, kept at
 * most 30 s, one read at a time. FAIL CLOSED: a list that cannot be read seats no guest (the room's
 * own rule). The registry's edge asked the same list a moment before; this is the sandbox's own look.
 */
export function roomGuests(deps: { readonly read: () => Promise<readonly string[] | null>; readonly now?: () => number }): (handle: string) => Promise<boolean> {
  let held: { readonly list: readonly string[]; readonly at: number } | null = null
  let reading: Promise<readonly string[] | null> | null = null
  const now = deps.now ?? Date.now
  return async (handle) => {
    if (held === null || now() - held.at >= GUEST_LIST_MS) {
      reading ??= deps.read().catch(() => null).finally(() => { reading = null })
      const list = await reading
      held = list === null ? null : { list, at: now() }
    }
    return held !== null && held.list.includes(handle)
  }
}

/**
 * Where a person opens the table a host key's fingerprint leads to: the app's page, told this computer
 * and the fingerprint. No `&` and nothing to escape: the address is written into a ticket's head and
 * read back from its bytes (native/app/ticket_open.go).
 */
export function ticketAddress(page: string, machine: string, print: string): string {
  return `${page}#${machine}/${print}`
}

export interface AppTables {
  /** The web door: answers under WEB_PREFIX alone. */
  web(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<void>
  /** The local door, for the Note server's `/t/…`: false when the address is none of a table's. */
  local(request: http.IncomingMessage, response: http.ServerResponse, url: URL): boolean
  stop(): void
}

export function createAppTables(deps: AppTableDeps): AppTables {
  // An agent's hosted tables and nothing else: none of the apps host's own games, no arena, and a few open tables a person.
  const tables = createAppsHost({ origin: `${deps.local()}${LOCAL_PREFIX}`, directory: deps.directory, now: deps.now, only: 'host', perAccount: OPEN_TABLES_MAX })
  const nobody = (): TableActor | null => null
  // Never asked for: neither door reaches a page of the table layer's own.
  const noPage = (): string => ''
  return {
    async web(request, response, url) {
      const claims = await appTableClaims(deps, request)
      if (claims === null) return respond(response, 401, { error: 'invalid_token' })
      const route = url.pathname.slice(WEB_PREFIX.length)
      if (!url.pathname.startsWith(`${WEB_PREFIX}/`) || !WEB_ROUTE.test(route)) return respond(response, 404, { error: 'not_found' })
      const person: TableActor = { username: claims.sub, via: 'bearer' }
      // The person's token is the app's, not a table's key: the table layer is told who it is, and reads no credential.
      delete request.headers.authorization
      // The host's page crosses as JSON, for the app's frame: the relay carries an API's answers and refuses a page (relay/src/canvas-policy.ts · isPageType).
      const paged = /^\/api\/g\/([a-z0-9]{12})\/page$/.exec(route)
      if (paged) {
        const found = request.method === 'GET' ? tables.hostPageOf(paged[1]) : null
        return respond(response, found ? 200 : 404, found ?? { error: 'not_found' })
      }
      if (!tables.handle(request, response, new URL(`${route}${url.search}`, 'http://table.local'), () => person, noPage)) respond(response, 404, { error: 'not_found' })
    },
    local(request, response, url) {
      const route = url.pathname.slice(LOCAL_PREFIX.length)
      if (!url.pathname.startsWith(`${LOCAL_PREFIX}/`)) return false
      // Where the host's script sends people: the app's page, with this computer and the key's fingerprint.
      const here = /^\/api\/here\/([a-f0-9]{64})$/.exec(route)
      if (here && request.method === 'GET') {
        const machine = deps.machine()
        respond(response, machine === null ? 503 : 200, machine === null ? { error: 'no_account' } : { ticket: ticketAddress(deps.page, machine, here[1]) })
        return true
      }
      // What an agent player reads before it plays: no secret in it, and the address its seat is given.
      const rules = /^\/g\/[a-z0-9]{12}\/agents\.txt$/.test(route) && request.method === 'GET'
      if (!rules && !LOCAL_ROUTE.test(route)) return false
      // A person's own session is never read here: a seat key or the host key is all a local caller has.
      const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
      if (bearer !== '' && !bearer.startsWith('cks_') && !bearer.startsWith('ckh_')) delete request.headers.authorization
      return tables.handle(request, response, new URL(`${route}${url.search}`, 'http://table.local'), nobody, noPage)
    },
    stop: () => tables.stop()
  }
}
