/**
 * AN APP OF COOKREW.DEV/APPS, SIGNED IN (owner 2026-12-25: 「直接登录复用auth.cookrew.dev的登录鉴权，
 * 以后所有发到apps的应用遵守同一规则」). One rule for every app published there, the same three parts a
 * person's MCP endpoint has (shared/mcp-access.ts), agreed here by the registry's authorization pages
 * (registry/src/apps-auth.ts), its edge (registry/src/apps-edge.ts) and the person's own computers
 * (src/main/app-board-remote.ts):
 *
 *   app        a static page of the site, listed in WEB_APPS: its id, where it lives, what it may ask.
 *              Nothing registers itself: an app is one because it is in this list.
 *   sign-in    the page sends the browser to `<auth>/apps/authorize?app&code_challenge&state`. The
 *              person signs in THERE, as for everything else, and allows the app by name. What comes
 *              back to the app's own address is a one-use code in the fragment, spent with the PKCE
 *              verifier at `<auth>/apps/token`. No password, passkey or session ever reaches an app.
 *   token      `${base64url(JSON claims)}.${base64url(ed25519 signature)}`, signed with the registry's
 *              identity key, typ 'app-access' and scope 'app', which no other verifier of that key
 *              accepts. Its audience is ONE app's resource (`<api>/v2/apps/<id>`), its subject one
 *              person, and it names the sign-in it was allowed under (`sid`): signing out there, or
 *              "not me", ends the app's reach at the edge at once.
 *   resource   `<api>/v2/apps/<id>/…`, answered by the edge: the person's computers, and each one's own
 *              answer carried over the relay to `api/apps/<id>/…` on that computer, which checks the
 *              token again itself. Nothing an app reads or writes is kept on the registry.
 */

export const APP_TOKEN_TYP = 'app-access'

/** What an app may be allowed; each route of a computer needs one (src/main/app-board-remote.ts). */
export const APP_SCOPES = ['board:read', 'board:write', 'dispatch'] as const
export type AppScope = (typeof APP_SCOPES)[number]

/** Twelve hours, as a console's pass to a machine: a board left open through a working day. */
export const APP_TOKEN_TTL_MS = 12 * 60 * 60 * 1000

export interface WebApp {
  readonly id: string
  /** As the person is asked: "<name> wants to …". */
  readonly name: string
  /** Its page on the site, where the code goes back to. Never chosen by a request. */
  readonly path: string
  readonly scopes: readonly AppScope[]
  /** What the person is told it may do, for an app whose scopes do not say it all (one that reaches no sheet). */
  readonly asks?: readonly string[]
  /** Where what it touches is kept, as the person is told; without it, the words for a sheet's tasks. */
  readonly kept?: string
  /**
   * Also reaches the SANDBOXES the person may enter: their own, and a shared one they are a member of
   * (the room's guest list at the registry). Off for every app that does not say so. Such a computer is
   * never handed the person's own token: the edge gives it a pass for that one computer (appRoomResourceFor).
   */
  readonly rooms?: true
}

/** THE APPS THAT SIGN IN. One more is one more line here, and nothing else on the registry. */
export const WEB_APPS: readonly WebApp[] = [
  { id: 'note', name: 'coboard', path: '/app/note', scopes: ['board:read', 'board:write', 'dispatch'] },
  // A game an agent hosts on one of the person's computers (src/main/app-table-remote.ts). It asks for no
  // scope: it reaches no sheet and no agent, only the tables' own door.
  {
    id: 'table', name: 'Game table', path: '/app/table', scopes: [],
    asks: ['Open and play at the game tables an agent hosts on your computers, and in a shared sandbox you are a member of, as you'],
    rooms: true,
    kept: 'A table lives on the computer its host agent runs on, and is reached through Cookrew\'s relay; none of it is kept on Cookrew\'s servers. Signing out here ends it at once.'
  }
]

export const webAppById = (id: unknown): WebApp | null => (typeof id === 'string' ? (WEB_APPS.find((app) => app.id === id) ?? null) : null)

export interface AppAccessClaims {
  readonly typ: typeof APP_TOKEN_TYP
  readonly scope: 'app'
  /** The person (their handle). */
  readonly sub: string
  /** The app's resource: appResourceFor(api, app). */
  readonly aud: string
  readonly app: string
  readonly scopes: readonly AppScope[]
  /** This connection: one consent. */
  readonly cid: string
  /** The sign-in on the auth host it was allowed under; the edge asks whether it still stands. */
  readonly sid: string
  readonly iat: number
  readonly exp: number
}

const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const APP_ID = /^[a-z][a-z0-9-]{0,31}$/

/** An app's resource URL at a registry's API origin. */
export function appResourceFor(apiOrigin: string, app: string): string {
  return `${apiOrigin.replace(/\/+$/, '')}/v2/apps/${app}`
}

/**
 * The audience of a PASS FOR ONE SANDBOX (registry/src/apps-edge.ts): the app's resource, narrowed to
 * that computer. The edge reads no such audience, so a pass handed to a sandbox opens nothing when it
 * is sent back to the edge: not the person's computers, and not another sandbox.
 */
export function appRoomResourceFor(apiOrigin: string, app: string, machine: string): string {
  return `${appResourceFor(apiOrigin, app)}/m/${machine}`
}

/** How long a pass for one sandbox lives: one exchange's worth. A page asks again each time, with its own token. */
export const APP_ROOM_PASS_MS = 60_000

export const isAppScope = (value: unknown): value is AppScope => typeof value === 'string' && (APP_SCOPES as readonly string[]).includes(value)

/**
 * The claims of a token's body, checked for shape, time, audience and (when the reader is one
 * person's computer) subject; null otherwise. The SIGNATURE is the caller's to check first.
 */
export function readAppClaims(token: string, expect: { readonly aud: string; readonly now: number; readonly sub?: string }): AppAccessClaims | null {
  const [body] = token.split('.')
  if (!body) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const c = parsed as Record<string, unknown>
  if (c.typ !== APP_TOKEN_TYP || c.scope !== 'app') return null
  if (typeof c.exp !== 'number' || !Number.isFinite(c.exp) || c.exp <= expect.now) return null
  if (typeof c.iat !== 'number' || c.iat > expect.now + 60_000) return null
  if (typeof c.sub !== 'string' || !HANDLE.test(c.sub) || (expect.sub !== undefined && c.sub !== expect.sub)) return null
  if (typeof c.app !== 'string' || !APP_ID.test(c.app) || c.aud !== expect.aud) return null
  if (typeof c.cid !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(c.cid)) return null
  if (typeof c.sid !== 'string' || c.sid.length === 0 || c.sid.length > 128) return null
  if (!Array.isArray(c.scopes) || !c.scopes.every(isAppScope)) return null
  return { typ: APP_TOKEN_TYP, scope: 'app', sub: c.sub, aud: c.aud, app: c.app, scopes: c.scopes as AppScope[], cid: c.cid, sid: c.sid, iat: c.iat, exp: c.exp }
}

/** The route of an app on a person's computer: `api/apps/<id>/<rest>`, as the relay carries it. */
export const APP_MACHINE_PREFIX = '/api/apps'
