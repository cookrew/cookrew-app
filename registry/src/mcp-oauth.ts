import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  MCP_SCOPES,
  MCP_TOKEN_TTL_MS,
  MCP_TOKEN_TYP,
  mcpResourceFor,
  readMcpScopes,
  type McpAccessClaims,
  type McpScope
} from '../../src/shared/mcp-access'
import { callerAddress, Limiter } from './v2-limiter'

/**
 * THE AUTHORIZATION SERVER FOR PEOPLE'S MCP ENDPOINTS (design docs/artifact-mcp-design-2026-12-22
 * · B7), on the auth host (its issuer), as the MCP authorization spec asks of one:
 *
 *   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
 *   POST /oauth/register                           RFC 7591 dynamic registration: public clients only
 *   GET  /oauth/authorize                          the consent page, for the signed-in person
 *   POST /oauth/authorize                          their answer: a code to the client's redirect, or access_denied
 *   POST /oauth/token                              the code for an access token (authorization_code + PKCE)
 *
 * OAuth 2.1's rules, all of them enforced: PKCE with S256 only; a redirect URI matched exactly
 * against a registered one, https or a loopback address (RFC 8252); a code used once, for ten
 * minutes, by the client it was given to, at the redirect it was given at. The RESOURCE parameter
 * (RFC 8707) is required at both steps and must be the signed-in person's own endpoint, so a token
 * is good for one person's machine only, and the token says so in `aud`.
 *
 * No refresh token: an access token lives an hour, and a client asks the person again after. A
 * connection (`cid`) is one consent, and the person's machine binds it to one workspace.
 */

export interface McpOAuthDeps {
  /** This server's origin (the auth host). */
  readonly issuer: string
  /** The registry API's origin, where resources live (mcp-edge.ts). */
  readonly apiOrigin: string
  /** Where registered clients are kept. */
  readonly file: string
  /** Signs a token's claims with the registry's identity key (identity.ts · signMcpAccess). */
  readonly sign: (claims: McpAccessClaims) => string
  /** The signed-in person on this request, by handle; null when nobody is. */
  readonly signedIn: (request: IncomingMessage) => string | null
  readonly now?: () => number
  readonly token?: (bytes: number) => string
  /** Proxies whose X-Forwarded-For is read for a caller's address (v2-limiter.ts · callerAddress). */
  readonly trustedProxies?: readonly string[]
}

export interface McpClient {
  readonly client_id: string
  readonly client_name: string
  readonly redirect_uris: readonly string[]
  readonly created: number
  /** When it was last given a code; a client never given one is let go after a day (UNUSED_MS). */
  readonly usedAt?: number
  /** The people who allowed it: only to them does an error go back to its redirect. */
  readonly allowedBy?: readonly string[]
}

interface PendingConsent {
  readonly username: string
  readonly client: McpClient
  readonly redirect: string
  readonly state: string | null
  readonly challenge: string
  readonly resource: string
  readonly scopes: readonly McpScope[]
  readonly expires: number
}

interface Code {
  readonly username: string
  readonly clientId: string
  readonly redirect: string
  readonly challenge: string
  readonly resource: string
  readonly scopes: readonly McpScope[]
  readonly cid: string
  readonly expires: number
}

const CODE_MS = 10 * 60 * 1000
/** A registration never used for a code is forgotten after this. */
const UNUSED_MS = 24 * 60 * 60 * 1000
/** Registrations one address may make in an hour. */
const REGISTER_PER_HOUR = 10
const CONSENT_MS = 10 * 60 * 1000
const CLIENTS_MOST = 10_000
const NAME_MAX = 80
const URIS_MOST = 5
const BODY_MAX = 16 * 1024
const HEADERS = { 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff' }

export type Refusal = { readonly status: number; readonly error: string; readonly description: string }
const refusal = (status: number, error: string, description: string): Refusal => ({ status, error, description })

/** May a client be sent back here: https anywhere, or http on this computer's loopback (RFC 8252 §7.3). */
export function redirectAllowed(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 512) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.hash !== '' || url.username !== '' || url.password !== '') return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

const s256 = (verifier: string): string => createHash('sha256').update(verifier, 'ascii').digest('base64url')
const PKCE = /^[A-Za-z0-9._~-]{43,128}$/
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/

/** Is this one of the authorization server's paths (answered by handle below)? */
export const isMcpOAuthPath = (pathname: string): boolean =>
  pathname === '/.well-known/oauth-authorization-server' || pathname === '/oauth/register' || pathname === '/oauth/authorize' || pathname === '/oauth/token'

export function createMcpOAuth(deps: McpOAuthDeps) {
  const now = deps.now ?? Date.now
  const token = deps.token ?? ((bytes: number) => randomBytes(bytes).toString('base64url'))
  const consents = new Map<string, PendingConsent>()
  const codes = new Map<string, Code>()

  const readClients = (): Record<string, McpClient> => {
    try {
      return existsSync(deps.file) ? (JSON.parse(readFileSync(deps.file, 'utf8')) as Record<string, McpClient>) : {}
    } catch {
      return {}
    }
  }
  let clients = readClients()
  const registrations = new Limiter(REGISTER_PER_HOUR, 60 * 60 * 1000, now)
  // ONE WRITE AT A TIME, OFF THE REQUEST: a change asks for a write; changes made while one is
  // under way are written by one more after it, never by a write per change.
  let writing: Promise<void> | null = null
  let again = false
  const saveClients = (): void => {
    if (writing) {
      again = true
      return
    }
    again = false
    const snapshot = JSON.stringify(clients)
    writing = new Promise<void>((resolve) => setImmediate(resolve))
      .then(async () => {
        const tmp = `${deps.file}.${process.pid}.tmp`
        mkdirSync(path.dirname(deps.file), { recursive: true })
        await writeFile(tmp, snapshot, { mode: 0o600 })
        await rename(tmp, deps.file)
      })
      .catch((error: unknown) => console.error('mcp oauth: clients not saved:', error))
      .finally(() => {
        writing = null
        if (again) saveClients()
      })
  }
  /** Resolves once every change so far is on disk. */
  const saved = async (): Promise<void> => {
    while (writing !== null) await writing
  }
  /** Registrations never used for a code within a day are let go. */
  const forgetUnused = (): void => {
    const cutoff = now() - UNUSED_MS
    const kept = Object.fromEntries(Object.entries(clients).filter(([, c]) => c.usedAt !== undefined || c.created >= cutoff))
    if (Object.keys(kept).length !== Object.keys(clients).length) {
      clients = kept
      saveClients()
    }
  }
  forgetUnused()
  const sweep = (): void => {
    const at = now()
    for (const [key, one] of consents) if (one.expires <= at) consents.delete(key)
    for (const [key, one] of codes) if (one.expires <= at) codes.delete(key)
  }

  const metadata = () => ({
    issuer: deps.issuer,
    authorization_endpoint: `${deps.issuer}/oauth/authorize`,
    token_endpoint: `${deps.issuer}/oauth/token`,
    registration_endpoint: `${deps.issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...MCP_SCOPES]
  })

  function register(body: unknown, address = 'unknown'): { status: 201; body: McpClient & Record<string, unknown> } | Refusal {
    if (!registrations.take(address)) return refusal(429, 'slow_down', 'Too many registrations from here; try again later')
    forgetUnused()
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
    const uris = b.redirect_uris
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > URIS_MOST || !uris.every(redirectAllowed)) {
      return refusal(400, 'invalid_redirect_uri', 'redirect_uris: one to five https or loopback http addresses')
    }
    const method = b.token_endpoint_auth_method
    if (method !== undefined && method !== 'none') return refusal(400, 'invalid_client_metadata', 'Only public clients (token_endpoint_auth_method none) are registered')
    if (Object.keys(clients).length >= CLIENTS_MOST) return refusal(503, 'temporarily_unavailable', 'Registration is full just now')
    const rawName = typeof b.client_name === 'string' ? b.client_name.replace(/[\u0000-\u001f\u007f]/g, '').trim() : ''
    const client: McpClient = { client_id: `mcp_${token(18)}`, client_name: rawName.slice(0, NAME_MAX) || 'An MCP client', redirect_uris: [...new Set(uris)], created: now() }
    clients = { ...clients, [client.client_id]: client }
    saveClients()
    return {
      status: 201,
      body: { ...client, token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }
    }
  }

  /** An authorization request, checked; the consent to show, or why not. Errors before the client is known are never redirected. */
  function authorize(query: URLSearchParams, username: string): { ticket: string; consent: PendingConsent } | Refusal | { redirect: string } {
    sweep()
    const client = clients[query.get('client_id') ?? '']
    const redirect = query.get('redirect_uri') ?? ''
    if (!client) return refusal(400, 'invalid_client', 'This client is not registered')
    if (!client.redirect_uris.includes(redirect)) return refusal(400, 'invalid_request', 'redirect_uri is not one this client registered')
    const state = query.get('state')
    // AN ERROR GOES BACK ONLY TO A CLIENT THIS PERSON ALLOWED: anyone can register a redirect, and an
    // error sent to it unasked would make this page a way to send people anywhere.
    const allowed = client.allowedBy?.includes(username) === true
    const back = (error: string, description: string): { redirect: string } | Refusal =>
      allowed ? { redirect: withQuery(redirect, { error, error_description: description, ...(state ? { state } : {}) }) } : refusal(400, error, description)
    if (query.get('response_type') !== 'code') return back('unsupported_response_type', 'response_type must be code')
    if (query.get('code_challenge_method') !== 'S256' || !CHALLENGE.test(query.get('code_challenge') ?? '')) return back('invalid_request', 'PKCE with S256 is required')
    const resource = query.get('resource')
    if (resource !== mcpResourceFor(deps.apiOrigin, username)) return back('invalid_target', 'resource must be your own MCP endpoint')
    const scopes = readMcpScopes(query.get('scope'))
    if (scopes === null || scopes.length === 0) return back('invalid_scope', `scope is some of: ${MCP_SCOPES.join(' ')}`)
    const ticket = token(24)
    const consent: PendingConsent = { username, client, redirect, state, challenge: query.get('code_challenge') ?? '', resource, scopes, expires: now() + CONSENT_MS }
    consents.set(ticket, consent)
    return { ticket, consent }
  }

  /** The person's answer to a consent; the client's redirect. */
  function decide(ticket: string, username: string, allow: boolean): { redirect: string } | Refusal {
    sweep()
    const consent = consents.get(ticket)
    if (!consent || consent.username !== username) return refusal(400, 'invalid_request', 'This consent has expired; start again from the client')
    consents.delete(ticket)
    const held = clients[consent.client.client_id]
    if (!held) return refusal(400, 'invalid_client', 'This client is no longer registered')
    if (allow) {
      clients = { ...clients, [held.client_id]: { ...held, usedAt: now(), allowedBy: [...new Set([...(held.allowedBy ?? []), username])] } }
      saveClients()
    }
    const state: Record<string, string> = consent.state ? { state: consent.state } : {}
    if (!allow) return { redirect: withQuery(consent.redirect, { error: 'access_denied', ...state }) }
    const code = token(32)
    codes.set(code, {
      username, clientId: consent.client.client_id, redirect: consent.redirect, challenge: consent.challenge,
      resource: consent.resource, scopes: consent.scopes, cid: token(12), expires: now() + CODE_MS
    })
    return { redirect: withQuery(consent.redirect, { code, ...state }) }
  }

  function exchange(form: URLSearchParams): { status: 200; body: Record<string, unknown> } | Refusal {
    sweep()
    if (form.get('grant_type') !== 'authorization_code') return refusal(400, 'unsupported_grant_type', 'grant_type must be authorization_code')
    const key = form.get('code') ?? ''
    const code = codes.get(key)
    // A code is spent by being presented, right or wrong: a guessed verifier gets one try.
    codes.delete(key)
    const verifier = form.get('code_verifier') ?? ''
    if (!code || code.clientId !== form.get('client_id') || code.redirect !== form.get('redirect_uri') || !PKCE.test(verifier) || s256(verifier) !== code.challenge) {
      return refusal(400, 'invalid_grant', 'The code is unknown, used, expired, or not this client\'s')
    }
    if (form.get('resource') !== code.resource) return refusal(400, 'invalid_target', 'resource must be the one the person agreed to')
    const iat = now()
    const claims: McpAccessClaims = {
      typ: MCP_TOKEN_TYP, scope: 'mcp', sub: code.username, aud: code.resource, scopes: code.scopes, cid: code.cid,
      client: clients[code.clientId]?.client_name ?? 'An MCP client', iat, exp: iat + MCP_TOKEN_TTL_MS
    }
    return { status: 200, body: { access_token: deps.sign(claims), token_type: 'Bearer', expires_in: Math.floor(MCP_TOKEN_TTL_MS / 1000), scope: code.scopes.join(' ') } }
  }

  /** Answered it? False for any other path. */
  async function handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    const method = (request.method ?? 'GET').toUpperCase()
    const route = url.pathname
    if (route === '/.well-known/oauth-authorization-server' && method === 'GET') return json(response, 200, metadata())
    if (route === '/oauth/register' && method === 'POST') {
      const body = await readBody(request)
      let parsed: unknown = null
      try {
        parsed = body === null ? null : JSON.parse(body)
      } catch {
        parsed = null
      }
      const out = register(parsed, callerAddress(request.headers, request.socket.remoteAddress, deps.trustedProxies ?? []))
      return 'error' in out ? json(response, out.status, { error: out.error, error_description: out.description }) : json(response, out.status, out.body)
    }
    if (route === '/oauth/token' && method === 'POST') {
      const body = await readBody(request)
      const out = exchange(new URLSearchParams(body ?? ''))
      return 'error' in out ? json(response, out.status, { error: out.error, error_description: out.description }) : json(response, 200, out.body)
    }
    if (route !== '/oauth/authorize') return false
    const username = deps.signedIn(request)
    if (method === 'GET') {
      if (username === null) return page(response, 401, signInPage(deps.issuer))
      const out = authorize(url.searchParams, username)
      if ('redirect' in out) return redirectTo(response, out.redirect)
      if ('error' in out) return page(response, out.status, messagePage(out.description))
      return page(response, 200, consentPage(out.ticket, out.consent))
    }
    if (method !== 'POST') return false
    // A form of this page only: a page elsewhere cannot answer for the person.
    if (request.headers.origin !== deps.issuer) return page(response, 403, messagePage('That answer did not come from this page.'))
    if (username === null) return page(response, 401, signInPage(deps.issuer))
    const form = new URLSearchParams((await readBody(request)) ?? '')
    const out = decide(form.get('ticket') ?? '', username, form.get('decision') === 'allow')
    return 'error' in out ? page(response, out.status, messagePage(out.description)) : redirectTo(response, out.redirect)
  }

  return { metadata, register, authorize, decide, exchange, handle, saved }
}

function withQuery(base: string, params: Record<string, string>): string {
  const url = new URL(base)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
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

function json(response: ServerResponse, status: number, body: unknown): true {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(status, { ...HEADERS, 'content-type': 'application/json', 'content-length': String(payload.byteLength) })
  response.end(payload)
  return true
}

function redirectTo(response: ServerResponse, location: string): true {
  response.writeHead(302, { ...HEADERS, location, 'content-length': '0' })
  response.end()
  return true
}

const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'"

function page(response: ServerResponse, status: number, html: string): true {
  const payload = Buffer.from(html, 'utf8')
  response.writeHead(status, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_POLICY, 'x-frame-options': 'DENY', 'content-length': String(payload.byteLength) })
  response.end(payload)
  return true
}

const escape = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const SCOPE_WORDS: Readonly<Record<McpScope, string>> = {
  'artifact:publish': 'Put pages, documents and files on your canvas',
  handoff: 'Hand them to you and wait for you to hand them back',
  'feedback:read': 'Read the comments you leave on what it gave you',
  'feedback:write': 'Reply in those comment threads'
}

const shell = (body: string): string =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cookrew</title>` +
  `<style>body{font:16px system-ui,sans-serif;max-width:30rem;margin:3rem auto;padding:0 1rem;color:#1d1d1f}` +
  `@media (prefers-color-scheme:dark){body{background:#141416;color:#ececef}}button{font:inherit;padding:.6rem 1.2rem;border-radius:99px;margin-right:.5rem}</style>${body}`

function consentPage(ticket: string, consent: PendingConsent): string {
  const host = new URL(consent.redirect).host
  const can = consent.scopes.map((one) => `<li>${escape(SCOPE_WORDS[one])}</li>`).join('')
  return shell(
    `<h1>${escape(consent.client.client_name)} wants to hand you work</h1>` +
    `<p>It would connect to your Cookrew as <b>${escape(consent.username)}</b> and may:</p><ul>${can}</ul>` +
    `<p>What it sends lands on your own computer, in your Handoffs workspace. It goes back to ${escape(host)}.</p>` +
    `<form method="post" action="/oauth/authorize"><input type="hidden" name="ticket" value="${escape(ticket)}">` +
    `<button name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button></form>`
  )
}

const signInPage = (issuer: string): string => shell(`<h1>Sign in first</h1><p><a href="${escape(issuer)}/">Sign in to Cookrew</a> in this browser, then come back to this page.</p>`)
const messagePage = (words: string): string => shell(`<h1>Not connected</h1><p>${escape(words)}</p>`)
