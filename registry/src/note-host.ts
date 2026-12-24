import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { emptyDoc } from '../../note-site/board.mjs'
import { readSnapshot } from '../../note-site/local.mjs'
import { agentRules } from '../../note-site/rules.mjs'
import { ASSETS } from './assets-bundle'
import { json, readJsonBody } from './http'
import { sessionTokenOf, signedIn, type V2Identity } from './v2-http'
import { Limiter } from './v2-limiter'
import { isHosted } from './hosted-scope'
import { createAppsHost, type AppKind, type TableActor } from './apps-host'
import { galleryPage } from '../../note-site/apps.mjs'
import { hostPlaybook } from '../../note-site/host-rules.mjs'

const randomId = (): string => randomBytes(32).toString('base64url')
const opaque = /^[A-Za-z0-9_-]{43}$/
const retention = 30 * 24 * 60 * 60 * 1000
const headers = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }
const api = '/v2/me/note-snapshots'

export function createNoteHost(v2: V2Identity, origin: string, directory: string, tablesDirectory = path.join(path.dirname(directory), 'app-tables')) {
  const host = new URL(origin).host.toLowerCase()
  const apps = createAppsHost({ origin, directory: tablesDirectory })
  const limit = new Limiter(20)
  const grants = new Map<string, { challenge: string; token: string; expires: number }>()
  const sessions = new Map<string, { token: string; expires: number }>()
  const sessionCookie = origin.startsWith('https:') ? '__Host-cr_note' : 'cr_note'
  const accountDirectory = (account: { username: string; claimedAt: number }): string =>
    path.join(directory, createHash('sha256').update(`${account.username}\0${account.claimedAt}`).digest('hex'))
  const sweep = (): void => {
    const now = Date.now()
    for (const map of [grants, sessions]) for (const [key, value] of map) if (value.expires <= now) map.delete(key)
  }
  const expireFiles = (): void => {
    if (!existsSync(directory)) return
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue
      const ownerDir = path.join(directory, entry.name)
      for (const file of readdirSync(ownerDir)) {
        if (!/^[A-Za-z0-9_-]{43}\.json$/.test(file)) continue
        const target = path.join(ownerDir, file)
        try {
          const record = JSON.parse(readFileSync(target, 'utf8')) as { expiresAt: number }
          if (record.expiresAt <= Date.now()) unlinkSync(target)
        } catch { /* Leave an unreadable file for the operator. */ }
      }
    }
  }
  const expiration = setInterval(() => { try { expireFiles() } catch {} }, 60 * 60 * 1000)
  expiration.unref()
  const responseJson = (response: ServerResponse, status: number, body: unknown): void => json(response, status, body, headers)
  const respond = (response: ServerResponse, type: string, body: string): void => {
    response.writeHead(200, { ...headers, 'content-type': type,
      'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" })
    response.end(body)
  }
  const browserToken = (request: IncomingMessage): string | null => {
    sweep()
    const cookie = (request.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${sessionCookie}=`))
    return sessions.get(cookie?.slice(sessionCookie.length + 1) ?? '')?.token ?? null
  }
  const fromToken = (token: string | null) => {
    const signed = token === null ? null : signedIn({ headers: { authorization: `Bearer ${token}` } } as IncomingMessage, v2, 'bearer', { console: true })
    return signed && !isHosted(signed.device) ? signed : null
  }
  /** Who is asking, for the online tables: this host's cookie, or an account's own token (never a console's, never a seat key). */
  const identify = (request: IncomingMessage): TableActor | null => {
    const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1]
    if (bearer !== undefined) {
      if (bearer.startsWith('cks_')) return null
      const signed = fromToken(sessionTokenOf(request, 'bearer'))
      return signed && signed.claims.via !== 'console' ? { username: signed.account.username, via: 'bearer' } : null
    }
    const signed = fromToken(browserToken(request))
    return signed ? { username: signed.account.username, via: 'cookie' } : null
  }
  const appPage = (app: AppKind, table: string | null): string =>
    ASSETS[app === 'swarm' ? 'swarm-page.html' : app === 'host' ? 'host-page.html' : 'five-page.html'].body.replace('<body>', `<body data-hosted="true" data-console="${v2.consoleOrigin ?? ''}" data-table="${table ?? ''}">`)
  const recordRequest = async (request: IncomingMessage, response: ServerResponse, pathname: string, browser: boolean): Promise<void> => {
    const method = request.method ?? 'GET'
    const allowedOrigin = browser ? origin : null
    if (method !== 'GET' && request.headers.origin !== (allowedOrigin ?? undefined)) return responseJson(response, 403, { error: 'bad_origin' })
    const token = browser ? browserToken(request) : sessionTokenOf(request, 'bearer')
    const signed = fromToken(token)
    if (!signed || (!browser && signed.claims.via === 'console')) return responseJson(response, 401, { error: 'unauthenticated' })
    const parts = pathname.split('/')
    const id = parts.at(-1) ?? ''
    const ownerDir = accountDirectory(signed.account)
    if (opaque.test(id) && (method === 'GET' || method === 'DELETE')) {
      const file = path.join(ownerDir, `${id}.json`)
      if (!existsSync(file)) return responseJson(response, 404, { error: 'not_found' })
      if (method === 'DELETE') {
        unlinkSync(file)
        return responseJson(response, 200, { ok: true })
      }
      const record = JSON.parse(readFileSync(file, 'utf8')) as { expiresAt: number }
      if (record.expiresAt <= Date.now()) return responseJson(response, 404, { error: 'not_found' })
      return responseJson(response, 200, record)
    }
    if (method !== 'POST' || (pathname !== api && pathname !== '/api/note-snapshots')) return responseJson(response, 405, { error: 'method_not_allowed' })
    if (!limit.take(signed.account.username)) return responseJson(response, 429, { error: 'rate_limited' })
    const body = await readJsonBody(request, 640 * 1024)
    if (!body.ok) return responseJson(response, body.reason === 'too_large' ? 413 : 400, { error: body.reason })
    const snapshot = readSnapshot(body.value)
    if (!snapshot) return responseJson(response, 400, { error: 'invalid_snapshot' })
    if (!fromToken(token)) return responseJson(response, 401, { error: 'unauthenticated' })
    mkdirSync(ownerDir, { recursive: true, mode: 0o700 })
    if (readdirSync(ownerDir).length >= 100) return responseJson(response, 409, { error: 'snapshot_limit' })
    const record = { id: randomId(), expiresAt: Date.now() + retention, ...snapshot }
    writeFileSync(path.join(ownerDir, `${record.id}.json`), JSON.stringify(record), { mode: 0o600, flag: 'wx' })
    return responseJson(response, 201, { id: record.id, url: `${origin}/saved/${record.id}` })
  }
  const run = (response: ServerResponse, work: Promise<void>): true => {
    void work.catch(() => {
      if (!response.headersSent) responseJson(response, 500, { error: 'note_unavailable' })
    })
    return true
  }
  return {
    stop: () => { clearInterval(expiration); apps.stop() },
    forget(account: { username: string; claimedAt: number }): void {
      apps.forget(account.username)
      const ownerDir = accountDirectory(account)
      if (!existsSync(ownerDir)) return
      for (const file of readdirSync(ownerDir)) if (/^[A-Za-z0-9_-]{43}\.json$/.test(file)) unlinkSync(path.join(ownerDir, file))
    },
    handleApi(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
      if (url.pathname === api || new RegExp(`^${api}/[A-Za-z0-9_-]{43}$`).test(url.pathname)) return run(response, recordRequest(request, response, url.pathname, false))
      if (url.pathname !== '/v2/me/note-handoff' || request.method !== 'POST') return false
      return run(response, (async () => {
        const token = sessionTokenOf(request, 'bearer')
        const signed = fromToken(token)
        if (!signed || !token || signed.claims.via !== 'console' || request.headers.origin !== v2.consoleOrigin) return responseJson(response, 401, { error: 'unauthenticated' })
        const body = await readJsonBody(request, 1024)
        const challenge = body.ok ? body.value.challenge : null
        if (typeof challenge !== 'string' || !opaque.test(challenge)) return responseJson(response, 400, { error: 'bad_challenge' })
        sweep()
        if (!limit.take(signed.account.username) || grants.size >= 4096) return responseJson(response, 429, { error: 'rate_limited' })
        const code = randomId()
        grants.set(code, { token, challenge, expires: Date.now() + 120_000 })
        responseJson(response, 201, { url: `${origin}/#note=${code}` })
      })())
    },
    handlePage(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
      if ((request.headers.host ?? '').toLowerCase() !== host) return false
      const route = url.pathname
      const method = request.method ?? 'GET'
      if (method === 'GET' && route === '/api/note-session') {
        const signed = fromToken(browserToken(request))
        responseJson(response, signed ? 200 : 401, signed ? { username: signed.account.username } : { error: 'unauthenticated' })
        return true
      }
      if (method === 'POST' && route === '/api/note-session') return run(response, (async () => {
        if (request.headers.origin !== origin) return responseJson(response, 403, { error: 'bad_origin' })
        const body = await readJsonBody(request, 1024)
        const { code, verifier } = body.ok ? body.value : {}
        sweep()
        const grant = typeof code === 'string' ? grants.get(code) : undefined
        if (!grant || typeof verifier !== 'string' || !opaque.test(verifier) || createHash('sha256').update(verifier).digest('base64url') !== grant.challenge || !fromToken(grant.token)) return responseJson(response, 401, { error: 'unauthenticated' })
        if (sessions.size >= 4096) return responseJson(response, 429, { error: 'rate_limited' })
        grants.delete(code as string)
        const id = randomId()
        sessions.set(id, { token: grant.token, expires: Date.now() + 15 * 60 * 1000 })
        response.setHeader('set-cookie', `${sessionCookie}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=900${origin.startsWith('https:') ? '; Secure' : ''}`)
        return responseJson(response, 200, { ok: true })
      })())
      if (route === '/api/note-snapshots' || /^\/api\/note-snapshots\/[A-Za-z0-9_-]{43}$/.test(route)) return run(response, recordRequest(request, response, route, true))
      if (apps.handle(request, response, url, identify, appPage)) return true
      if (method === 'GET' && route === '/five') {
        respond(response, 'text/html; charset=utf-8', appPage('five', null))
        return true
      }
      if (method === 'GET' && route === '/apps') {
        respond(response, 'text/html; charset=utf-8', galleryPage({ origin, slug: 'demo', hosted: true }))
        return true
      }
      if (method === 'GET' && (route === '/' || /^\/d\/[a-z0-9][a-z0-9-]{0,63}$/.test(route) || /^\/saved\/[A-Za-z0-9_-]{43}$/.test(route))) {
        respond(response, 'text/html; charset=utf-8', ASSETS['note-page.html'].body.replace('<body>', `<body data-cloud="true" data-console="${v2.consoleOrigin ?? ''}">`))
      } else if (method === 'GET' && /^\/d\/[a-z0-9][a-z0-9-]{0,63}\/agents\.txt$/.test(route)) {
        respond(response, 'text/plain; charset=utf-8', agentRules({ doc: route.split('/')[2], url: `${origin}${route.slice(0, -11)}`, api: null, card: 'TODO', state: emptyDoc() as unknown as Record<string, unknown> }))
      } else if (method === 'GET' && route === '/host/agents.txt') {
        respond(response, 'text/plain; charset=utf-8', hostPlaybook({ origin }))
      } else if (method === 'GET' && /^\/note-assets\/(board|rules|local|five|five-rules|swarm|swarm-rules|host-kit|host-blackjack)\.mjs$/.test(route)) {
        const asset = ASSETS[`note-${route.split('/').at(-1)}`]
        respond(response, asset.type, asset.body)
      } else responseJson(response, 404, { error: 'not_found' })
      return true
    }
  }
}
