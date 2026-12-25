import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { APP_TOKEN_TTL_MS, APP_TOKEN_TYP, appResourceFor, webAppById, type AppAccessClaims, type AppScope, type WebApp } from '../../src/shared/app-access'
import { esc, page as sitePage, respondPage, type Page } from './site-shell'
import { Limiter } from './v2-limiter'

/**
 * SIGNING IN TO AN APP OF COOKREW.DEV/APPS, on the auth host (shared/app-access.ts states the rule).
 * The app's page never sees a password, a passkey or a session: it sends the browser here, the
 * person signs in as for everything else and allows the app by name, and a one-use code goes back
 * to the app's own address, which only the page holding the PKCE verifier can spend.
 *
 *   GET  /apps/authorize?app&code_challenge&state   checked, kept as a ticket, and sent on to:
 *   GET  /apps/authorize/<ticket>                   signed out: the way in, which comes back here;
 *                                                   signed in: what the app asks, Allow or Deny
 *   POST /apps/authorize/<ticket>                   the person's answer, from this page only
 *   POST /apps/token   {app, code, verifier}        the code for a token; the app's page calls it
 *
 * THE TICKET IS IN THE PATH because the sign-in page comes back to a path and nothing else
 * (auth-site.ts · safeReturnPath): the request's own query would be lost on the way.
 *
 * WHERE THE CODE GOES IS NEVER ASKED: an app is one of WEB_APPS, and its page's address is in that
 * list. So this page cannot be made to send anybody anywhere but to an app of the site.
 *
 * THE CODE TRAVELS IN THE FRAGMENT, which no server, log or Referer sees; ten minutes, one use,
 * spent by being presented whatever the verifier was.
 */

export interface AppsAuthDeps {
  /** This server's origin (the auth host). */
  readonly issuer: string
  /** The site the apps are pages of (https://cookrew.dev). */
  readonly site: string
  readonly apiOrigin: string
  readonly console: string | null
  /** Signs a token's claims with the registry's identity key (identity.ts · signAppAccess). */
  readonly sign: (claims: AppAccessClaims) => string
  /** The person signed in on this host for this request (its cookie, never a bearer): handle and sitting. */
  readonly signedIn: (request: IncomingMessage) => { readonly username: string; readonly session: string } | null
  readonly now?: () => number
  readonly token?: (bytes: number) => string
}

interface Ticket {
  readonly app: WebApp
  readonly challenge: string
  readonly state: string
  readonly expires: number
}

interface Code {
  readonly username: string
  readonly session: string
  readonly app: WebApp
  readonly challenge: string
  readonly expires: number
}

const TICKET_MS = 20 * 60 * 1000
const CODE_MS = 10 * 60 * 1000
const HELD_MOST = 4096
const BODY_MAX = 4 * 1024
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/
const STATE = /^[A-Za-z0-9_-]{16,128}$/
const PKCE = /^[A-Za-z0-9._~-]{43,128}$/
const TICKET_PATH = /^\/apps\/authorize\/([A-Za-z0-9_-]{32})$/

const s256 = (verifier: string): string => createHash('sha256').update(verifier, 'ascii').digest('base64url')

/** What each scope lets the app do, in the words the person is asked with. */
export const APP_SCOPE_WORDS: Readonly<Record<AppScope, string>> = {
  'board:read': 'See the tasks of your agents, and what each agent is doing, on every computer signed in to your account',
  'board:write': 'Add tasks, and accept or reopen finished ones, on those computers',
  dispatch: 'Send a task to an agent on any of those computers, which starts it working'
}

export const isAppsAuthPath = (pathname: string): boolean =>
  pathname === '/apps/authorize' || pathname === '/apps/token' || TICKET_PATH.test(pathname)

export type AppsRefusal = { readonly status: number; readonly error: string; readonly description: string }
const refusal = (status: number, error: string, description: string): AppsRefusal => ({ status, error, description })

export function createAppsAuth(deps: AppsAuthDeps) {
  const now = deps.now ?? Date.now
  const token = deps.token ?? ((bytes: number) => randomBytes(bytes).toString('base64url'))
  const tickets = new Map<string, Ticket>()
  const codes = new Map<string, Code>()
  /** Codes one address may try to spend in a minute: a guessed code is 256 bits, this is for the noise. */
  const spending = new Limiter(30)
  const standalone = { site: deps.site, console: deps.console, home: '/account' }

  const sweep = (): void => {
    const at = now()
    for (const [key, one] of tickets) if (one.expires <= at) tickets.delete(key)
    for (const [key, one] of codes) if (one.expires <= at) codes.delete(key)
  }

  /** An app's request to sign somebody in, checked: the ticket it becomes. */
  function open(query: URLSearchParams): { ticket: string } | AppsRefusal {
    sweep()
    const app = webAppById(query.get('app'))
    if (app === null) return refusal(400, 'unknown_app', 'That is not an app of this site.')
    const challenge = query.get('code_challenge') ?? ''
    const state = query.get('state') ?? ''
    if (!CHALLENGE.test(challenge) || !STATE.test(state)) return refusal(400, 'invalid_request', 'The app did not ask in the way this page takes. Open it again from its own page.')
    if (tickets.size >= HELD_MOST) return refusal(503, 'busy', 'Too many sign-ins are waiting just now. Try again in a minute.')
    const ticket = token(24)
    tickets.set(ticket, { app, challenge, state, expires: now() + TICKET_MS })
    return { ticket }
  }

  const ticketOf = (id: string): Ticket | null => {
    sweep()
    return tickets.get(id) ?? null
  }

  /** The app's page with the answer in its fragment. */
  const back = (app: WebApp, params: Record<string, string>): string => `${deps.site}${app.path}#${new URLSearchParams(params).toString()}`

  /** The person's answer to a ticket: where the browser goes next. */
  function decide(id: string, who: { username: string; session: string }, allow: boolean): { redirect: string } | AppsRefusal {
    const ticket = ticketOf(id)
    if (ticket === null) return refusal(400, 'expired', 'This sign-in has expired. Open the app again from its own page.')
    tickets.delete(id)
    if (!allow) return { redirect: back(ticket.app, { error: 'access_denied', state: ticket.state }) }
    if (codes.size >= HELD_MOST) return refusal(503, 'busy', 'Too many sign-ins are waiting just now. Try again in a minute.')
    const code = token(32)
    codes.set(code, { username: who.username, session: who.session, app: ticket.app, challenge: ticket.challenge, expires: now() + CODE_MS })
    return { redirect: back(ticket.app, { code, state: ticket.state }) }
  }

  /** The code for a token. A code is spent by being presented, right or wrong. */
  function exchange(body: unknown): { status: 200; body: Record<string, unknown> } | AppsRefusal {
    sweep()
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
    const key = typeof b.code === 'string' ? b.code : ''
    const code = codes.get(key)
    codes.delete(key)
    const verifier = typeof b.verifier === 'string' ? b.verifier : ''
    if (!code || code.app.id !== b.app || !PKCE.test(verifier) || s256(verifier) !== code.challenge) {
      return refusal(400, 'invalid_grant', 'The code is unknown, used, expired, or not this app\'s.')
    }
    const iat = now()
    const claims: AppAccessClaims = {
      typ: APP_TOKEN_TYP, scope: 'app', sub: code.username, aud: appResourceFor(deps.apiOrigin, code.app.id), app: code.app.id,
      scopes: code.app.scopes, cid: token(12), sid: code.session, iat, exp: iat + APP_TOKEN_TTL_MS
    }
    return { status: 200, body: { access_token: deps.sign(claims), token_type: 'Bearer', expires_in: Math.floor(APP_TOKEN_TTL_MS / 1000), username: code.username, scopes: code.app.scopes } }
  }

  /** A page of this host, in the account page's own shell; `account` names the reader in its head when they are signed in. */
  const draw = (title: string, status: number, main: string, account: string | null = null): Page =>
    sitePage(
      { title: `${title} — Cookrew`, kind: 'app', cache: 0, status, noindex: true, scripts: ['device-id.js', 'site.js'], account, standalone },
      `<div class="wrap" style="padding-top:44px;max-width:60ch">${main}</div>`
    )

  const messagePage = (status: number, words: string): Page => draw('Not signed in to the app', status, `<h1 style="font-size:34px;line-height:1.15">Not signed in to the app</h1><p class="lede">${esc(words)}</p>`)

  /** Signed out: the one way in (site.js · data-signin), which comes back to this very path. */
  const signInPage = (app: WebApp): Page =>
    draw(`Sign in to ${app.name}`, 401,
      `<h1 style="font-size:34px;line-height:1.15">Sign in to open ${esc(app.name)}</h1>
<p class="lede">${esc(app.name)} is an app of ${esc(new URL(deps.site).host)}. Sign in to your Cookrew account here first; you are asked what it may do before anything is shared with it.</p>
<p class="row"><button class="btn primary lg" data-signin>Sign in or register</button></p>`)

  const consentPage = (id: string, ticket: Ticket, username: string): Page =>
    draw(`${ticket.app.name} asks to sign in`, 200,
      `<h1 style="font-size:34px;line-height:1.15">${esc(ticket.app.name)} wants to work with your computers</h1>
<p class="lede">You are signed in as <b>@${esc(username)}</b>. If you allow it, ${esc(ticket.app.name)} at ${esc(new URL(deps.site).host)}${esc(ticket.app.path)} may, for the next twelve hours in this browser:</p>
<ul>${[...ticket.app.scopes.map((one) => APP_SCOPE_WORDS[one]), ...(ticket.app.asks ?? [])].map((words) => `<li>${esc(words)}</li>`).join('')}</ul>
<p class="meta">${esc(ticket.app.kept ?? "Tasks are read from your own computers when the app asks, and carried through Cookrew's relay; none is kept on Cookrew's servers. Signing out here ends it at once.")}</p>
<form method="post" action="/apps/authorize/${esc(id)}" class="row" style="margin:18px 0 36px">
<button class="btn primary lg" name="decision" value="allow">Allow</button>
<button class="btn lg" name="decision" value="deny">Deny</button>
</form>`, username)

  /**
   * THE WAY BACK, as a page and not a redirect: this page's policy lets a form go only to this
   * host (site-shell.ts · CSP.app), and a browser holds a form's redirect to that too.
   */
  const leavePage = (app: WebApp, url: string): Page => {
    const rendered = draw(`Back to ${app.name}`, 200, `<h1 style="font-size:34px;line-height:1.15">Going back to ${esc(app.name)}…</h1><p class="lede"><a class="btn primary" href="${esc(url)}">Continue to ${esc(app.name)}</a></p>`)
    return { ...rendered, body: rendered.body.replace('<head>', `<head><meta http-equiv="refresh" content="0;url=${esc(url)}">`) }
  }

  const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): true => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8')
    response.writeHead(status, { 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', vary: 'origin', ...headers, 'content-type': 'application/json; charset=utf-8', 'content-length': String(payload.byteLength) })
    response.end(payload)
    return true
  }
  /**
   * `same-origin`, not the shell's `no-referrer`: under that one a browser sends this page's own
   * form with `Origin: null`, and the answer is taken from this page's origin and no other. Nothing
   * of the address leaves this host either way: the app's page is another origin.
   */
  const show = (response: ServerResponse, rendered: Page): true => {
    respondPage(response, { ...rendered, headers: { ...rendered.headers, 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' } })
    return true
  }

  /** Answered it? False for any other path. */
  async function handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    const method = (request.method ?? 'GET').toUpperCase()
    const route = url.pathname
    if (!isAppsAuthPath(route)) return false
    // No bearer is read on this host (auth-host.ts): the person here is this browser's cookie.
    delete request.headers.authorization

    if (route === '/apps/token') {
      // THE APP'S PAGE CALLS THIS, from the site: the one origin told it may read the answer. No
      // cookie is read for it and none would help: the code and its verifier are the whole key.
      const cors: Record<string, string> = request.headers.origin === deps.site ? { 'access-control-allow-origin': deps.site } : {}
      if (method === 'OPTIONS') {
        if (request.headers.origin !== deps.site) return json(response, 403, { error: 'bad_origin' })
        response.writeHead(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600', 'cache-control': 'no-store', vary: 'origin' })
        response.end()
        return true
      }
      if (method !== 'POST') return json(response, 405, { error: 'method_not_allowed' }, { allow: 'POST', ...cors })
      if (request.headers.origin !== undefined && request.headers.origin !== deps.site) return json(response, 403, { error: 'bad_origin' })
      if (!spending.take(request.socket.remoteAddress ?? 'unknown')) return json(response, 429, { error: 'slow_down' }, cors)
      const raw = await readBody(request)
      let parsed: unknown = null
      try {
        parsed = raw === null ? null : JSON.parse(raw)
      } catch {
        parsed = null
      }
      const out = exchange(parsed)
      return 'error' in out ? json(response, out.status, { error: out.error, error_description: out.description }, cors) : json(response, 200, out.body, cors)
    }

    if (route === '/apps/authorize') {
      if (method !== 'GET') return json(response, 405, { error: 'method_not_allowed' }, { allow: 'GET' })
      const out = open(url.searchParams)
      if ('error' in out) return show(response, messagePage(out.status, out.description))
      response.writeHead(303, { location: `/apps/authorize/${out.ticket}`, 'cache-control': 'private, no-store', 'content-length': '0' })
      response.end()
      return true
    }

    const id = TICKET_PATH.exec(route)?.[1] ?? ''
    const ticket = ticketOf(id)
    if (method === 'GET') {
      if (ticket === null) return show(response, messagePage(400, 'This sign-in has expired. Open the app again from its own page.'))
      const who = deps.signedIn(request)
      return show(response, who === null ? signInPage(ticket.app) : consentPage(id, ticket, who.username))
    }
    if (method !== 'POST') return json(response, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
    // A form of this page only: a page elsewhere cannot answer for the person.
    if (request.headers.origin !== deps.issuer) return show(response, messagePage(403, 'That answer did not come from this page.'))
    const who = deps.signedIn(request)
    if (who === null) return show(response, ticket === null ? messagePage(400, 'This sign-in has expired. Open the app again from its own page.') : signInPage(ticket.app))
    const form = new URLSearchParams((await readBody(request)) ?? '')
    const app = ticket?.app
    const out = decide(id, who, form.get('decision') === 'allow')
    return show(response, 'error' in out || app === undefined ? messagePage('error' in out ? out.status : 400, 'error' in out ? out.description : 'This sign-in has expired.') : leavePage(app, out.redirect))
  }

  return { open, decide, exchange, handle }
}

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size <= BODY_MAX) chunks.push(chunk)
    })
    request.on('end', () => resolve(size > BODY_MAX ? null : Buffer.concat(chunks).toString('utf8')))
    request.on('error', () => resolve(null))
  })
}
