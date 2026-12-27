import http from 'node:http'
import net from 'node:net'
import type { TLSSocket } from 'node:tls'
import type { Duplex } from 'node:stream'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { loopbackPortAllowed } from './loopback-forward'
import { hostKey } from './host-gate'
import { addressFromTrustedName, coveredByWildcard, forwardName, forwardTargetOf, type ForwardTarget } from '../shared/reach-names'

/**
 * B1 — A PORT OF THIS MAC, IN THE OWNER'S OWN BROWSER, BY NAME
 * (owner 12-20 02:05 「改registry」; native/OPEN-IN-BROWSER.md §5).
 *
 * `https://p5173--192-168-2-40.<id>.d.cookrew.dev:8643/` is this Mac's own
 * 127.0.0.1:5173, reached DIRECTLY (same Wi-Fi or tailnet) by the browser of
 * the console or the phone. The registry answers the name with the same gated
 * address as `192-168-2-40.<id>` (dns-zone.ts · splitForwardLabel); the
 * wildcard this Mac already holds covers it (one label); TLS ends HERE, so no
 * relay ever holds the page in the clear (12-08 sealed-only).
 *
 * WHO GETS IN. Nobody by knowing the name. The owner's app asks the Mac, over
 * its paired and non-plain-relay line, for a CLAIM: a one-time, two-minute,
 * HMAC'd ticket bound to the port and the path (`POST /api/forward/<port>`,
 * mobile-api.ts). The browser opens `/__cookrew/claim?t=…` on the port's name;
 * the Mac spends the ticket, sets `__Host-cookrew-fwd` (HttpOnly, Secure,
 * host-only by the `__Host-` rule, so no sibling name can plant or read it),
 * and 303s to the path without the ticket. Every other request on the name
 * needs that cookie. A forwarded link is useless to anyone else: the cookie is
 * in one browser and the ticket is already spent.
 *
 * WHAT IS FORWARDED. Only this Mac's loopback (127.0.0.1, then ::1), only
 * ports ≥ 1024 that are not Cookrew's own, only on the TLS listener, only for
 * a name whose address this Mac is publishing right now. HTTP streams both
 * ways with no size cap, and WebSocket upgrades are spliced, so a dev server's
 * HMR works. The upstream sees `Host: localhost:<port>` and, for its own page,
 * `Origin: http://localhost:<port>` — what it would see if the browser were on
 * this Mac — so vite's allowedHosts and same-origin checks pass. A request
 * that changes state (not GET/HEAD/OPTIONS) or opens a WebSocket from any
 * OTHER origin is refused here, because every *.cookrew.dev name is the same
 * SITE and SameSite cookies alone would let a sibling port drive this one.
 *
 * This module runs BEFORE the host gate (mobile-server.ts · handle): a port
 * name is not in companionHosts, and nothing here falls through to a product
 * route — a request it does not take is one it never looked at.
 */

export const FORWARD_COOKIE = '__Host-cookrew-fwd'
export const CLAIM_PATH = '/__cookrew/claim'
export const PING_PATH = '/__cookrew/ping'
export const CLAIM_TTL_MS = 2 * 60 * 1000
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000

export interface ForwardGateDeps {
  /** This Mac's device id and zone, or null with no account / no certificate. */
  readonly naming: () => { deviceId: string; zone: string } | null
  /** Every host this Mac answers for now (mobile-server · companionHosts). */
  readonly published: () => readonly string[]
  /** Ports never forwarded: Cookrew's own listeners. */
  readonly ownPorts: () => readonly number[]
  /** The TLS listener's port, which the port names are served on. */
  readonly tlsPort?: number
  /** The TLS server name of the request, or null when it did not arrive over TLS. */
  readonly tlsName?: (request: http.IncomingMessage) => string | null
  /** True for a request proven to have come down the relay bridge. */
  readonly relayed?: (request: http.IncomingMessage) => boolean
  readonly now?: () => number
  readonly secret?: Buffer
  /** Where loopback is dialled; tests point it at their own listener. */
  readonly dial?: (port: number, done: (error: Error | null, socket?: net.Socket) => void) => void
}

export type MintAnswer =
  | { readonly names: readonly string[]; readonly port: number; readonly claim: string; readonly expiresAt: number }
  | { readonly error: 'no_name' | 'bad_port' | 'bad_path'; readonly status: number }

export interface ForwardGate {
  /** A claim for `port`, landing on `path`, and the names it may be spent on. */
  mint(port: number, path?: string): MintAnswer
  /** True when the request was a port name's and is now answered. */
  request(request: http.IncomingMessage, response: http.ServerResponse): boolean
  /** The same for a WebSocket upgrade. */
  upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): boolean
}

const b64 = (value: Buffer | string): string => Buffer.from(value).toString('base64url')

/** `/…`, never `//host`, no CR/LF or backslash games. */
export function landingPath(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return '/'
  if (typeof raw !== 'string' || raw.length > 8192) return null
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null
  if (/[\r\n\t\0]/.test(raw)) return null
  return raw
}

/** Header names that belong to one hop. `upgrade` stays on the WebSocket path. */
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip'])

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The request's cookie header with ours taken out, or null when nothing is left. */
export function cookiesWithoutOurs(header: string | undefined): string | null {
  if (header === undefined) return null
  const kept = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.split('=')[0].trim() !== FORWARD_COOKIE)
  return kept.length === 0 ? null : kept.join('; ')
}

/** Every value of our cookie the browser sent (a sibling cannot set a `__Host-` one, but read all). */
function ourCookies(header: string | undefined): string[] {
  if (header === undefined) return []
  const out: string[] = []
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === FORWARD_COOKIE) out.push(part.slice(eq + 1).trim())
  }
  return out
}

/**
 * The upstream's Set-Cookie, made host-only: a `Domain=` would let a page of
 * this port plant cookies on every *.cookrew.dev name (console included).
 * Our own cookie name is not the upstream's to set.
 */
export function hostOnlySetCookie(value: string): string | null {
  const parts = value.split(';')
  const name = parts[0].split('=')[0].trim()
  if (name === FORWARD_COOKIE) return null
  return parts.filter((part, i) => i === 0 || !/^\s*domain\s*=/i.test(part)).join(';')
}

/** An absolute Location to the upstream's own loopback origin, put back on the port name. */
export function rewriteLocation(value: string, port: number, origin: string): string {
  for (const local of [`http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://[::1]:${port}`]) {
    if (value === local || value.startsWith(`${local}/`) || value.startsWith(`${local}?`) || value.startsWith(`${local}#`)) {
      return origin + value.slice(local.length)
    }
  }
  return value
}

function defaultDial(port: number, done: (error: Error | null, socket?: net.Socket) => void): void {
  const tryHost = (hosts: string[]): void => {
    const [host, ...rest] = hosts
    const socket = net.connect({ host, port })
    const fail = (error: Error): void => {
      socket.destroy()
      if (rest.length > 0) tryHost(rest)
      else done(error)
    }
    socket.once('error', fail)
    socket.once('connect', () => {
      socket.off('error', fail)
      done(null, socket)
    })
  }
  // vite and friends often bind `localhost`, which macOS may resolve to ::1 only.
  tryHost(['127.0.0.1', '::1'])
}

const defaultTlsName = (request: http.IncomingMessage): string | null => {
  const socket = request.socket as Partial<TLSSocket>
  if (socket.encrypted !== true) return null
  return typeof socket.servername === 'string' ? socket.servername.toLowerCase() : ''
}

const PAGE = (title: string, line: string): string =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
  `<body style="font:15px -apple-system,system-ui,sans-serif;max-width:32em;margin:15vh auto;padding:0 1em;color:#333">` +
  `<h1 style="font-size:18px">${title}</h1><p>${line}</p></body>`

export function createForwardGate(deps: ForwardGateDeps): ForwardGate {
  const secret = deps.secret ?? randomBytes(32)
  const now = deps.now ?? Date.now
  const tlsName = deps.tlsName ?? defaultTlsName
  const relayed = deps.relayed ?? ((): boolean => false)
  const dial = deps.dial ?? defaultDial
  /** Spent claim nonces until their own expiry. */
  const spent = new Map<string, number>()

  const sign = (body: string): string => b64(createHmac('sha256', secret).update(body).digest())
  const signed = (kind: string, payload: object): string => {
    const body = b64(JSON.stringify(payload))
    return `${body}.${sign(`${kind}.${body}`)}`
  }
  const opened = <T>(kind: string, token: string): T | null => {
    const dot = token.indexOf('.')
    if (dot <= 0) return null
    const body = token.slice(0, dot)
    const given = Buffer.from(token.slice(dot + 1))
    const held = Buffer.from(sign(`${kind}.${body}`))
    if (given.length !== held.length || !timingSafeEqual(given, held)) return null
    try {
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T
    } catch {
      return null
    }
  }

  const portOk = (port: number): boolean => loopbackPortAllowed(port, deps.ownPorts())

  /** This Mac's trusted names it publishes now, as bare hosts. */
  const trustedNow = (): string[] => {
    const naming = deps.naming()
    if (naming === null) return []
    return deps
      .published()
      .map((host) => host.toLowerCase().replace(/\.$/, ''))
      .filter((host) => coveredByWildcard(host, naming.deviceId, naming.zone) && addressFromTrustedName(host) !== null)
  }

  /** The port name this request was for, or null when it is not one of ours to take. */
  const targetOf = (request: http.IncomingMessage): ForwardTarget | null => {
    const naming = deps.naming()
    if (naming === null || relayed(request)) return null
    const host = request.headers.host
    if (typeof host !== 'string') return null
    const bare = host.trim().toLowerCase().replace(/:\d{1,5}$/, '')
    const target = forwardTargetOf(bare, naming.deviceId, naming.zone)
    if (target === null) return null
    // TLS only, and the name the handshake asked for is the name the request
    // asks for: no fronting a port name behind another SNI.
    const sni = tlsName(request)
    if (sni === null || sni !== target.host) return null
    // Only an address this Mac is publishing right now.
    const via = hostKey(target.via)
    if (!deps.published().some((entry) => hostKey(entry) === via)) return null
    return target
  }

  const originOf = (request: http.IncomingMessage, target: ForwardTarget): string => {
    const port = /:(\d{1,5})$/.exec(String(request.headers.host ?? '').trim())?.[1]
    return port === undefined || port === '443' ? `https://${target.host}` : `https://${target.host}:${port}`
  }

  const sessionOk = (request: http.IncomingMessage, target: ForwardTarget): boolean => {
    for (const value of ourCookies(request.headers.cookie)) {
      const session = opened<{ h?: unknown; e?: unknown }>('session', value)
      if (session !== null && session.h === target.host && typeof session.e === 'number' && session.e > now()) return true
    }
    return false
  }

  /**
   * A state change or a socket from another origin is not this page's, and
   * neither is any request another page makes here except a top-level
   * navigation (fetch metadata: a sibling port's page may LINK here, it may
   * not fetch, embed or frame this one with the owner's cookie attached).
   */
  const crossOrigin = (request: http.IncomingMessage, own: string, upgrade: boolean): boolean => {
    const site = request.headers['sec-fetch-site']
    if (!upgrade && (site === 'cross-site' || site === 'same-site')) {
      const mode = request.headers['sec-fetch-mode']
      const dest = request.headers['sec-fetch-dest']
      if (mode !== 'navigate' || (dest !== undefined && dest !== 'document')) return true
    }
    if (!upgrade && SAFE_METHODS.has((request.method ?? 'GET').toUpperCase())) return false
    const origin = request.headers.origin
    if (origin === undefined) {
      const site = request.headers['sec-fetch-site']
      return site === 'cross-site' || site === 'same-site'
    }
    return origin !== own
  }

  const upstreamHeaders = (request: http.IncomingMessage, target: ForwardTarget, own: string, upgrade: boolean): [string, string][] => {
    const local = `http://localhost:${target.port}`
    const out: [string, string][] = [['host', `localhost:${target.port}`]]
    const raw = request.rawHeaders
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const name = raw[i]
      const key = name.toLowerCase()
      let value = raw[i + 1]
      if (key === 'cookie') {
        const kept = cookiesWithoutOurs(value)
        if (kept === null) continue
        value = kept
      } else if (upgrade && (key === 'connection' || key === 'upgrade')) {
        out.push([name, value])
        continue
      } else if (HOP.has(key)) {
        continue
      } else if (key === 'origin' && value === own) {
        value = local
      } else if (key === 'referer' && (value === own || value.startsWith(`${own}/`))) {
        value = local + value.slice(own.length)
      }
      out.push([name, value])
    }
    return out
  }

  const refuse = (response: http.ServerResponse, status: number, title: string, line: string): void => {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    response.end(PAGE(title, line))
  }

  const claim = (request: http.IncomingMessage, response: http.ServerResponse, target: ForwardTarget, url: URL): void => {
    const ticket = opened<{ p?: unknown; u?: unknown; e?: unknown; n?: unknown }>('claim', url.searchParams.get('t') ?? '')
    const t = now()
    for (const [nonce, until] of spent) if (until <= t) spent.delete(nonce)
    const path = landingPath(ticket?.u)
    if (
      ticket === null ||
      ticket.p !== target.port ||
      typeof ticket.e !== 'number' ||
      ticket.e <= t ||
      typeof ticket.n !== 'string' ||
      spent.has(ticket.n) ||
      path === null
    ) {
      refuse(response, 403, 'This link has expired', 'Open the page again from its card in Cookrew. A link to this page works once, for two minutes, in the browser it was opened in.')
      return
    }
    spent.set(ticket.n, ticket.e)
    const session = signed('session', { h: target.host, e: t + SESSION_TTL_MS })
    response.writeHead(303, {
      location: path,
      'set-cookie': `${FORWARD_COOKIE}=${session}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer'
    })
    response.end()
  }

  return {
    mint(port, path) {
      if (!portOk(port)) return { error: 'bad_port', status: 403 }
      const landing = landingPath(path)
      if (landing === null) return { error: 'bad_path', status: 400 }
      const names = trustedNow()
        .map((host) => forwardName(host, port))
        .filter((name): name is string => name !== null)
      if (names.length === 0) return { error: 'no_name', status: 409 }
      const expiresAt = now() + CLAIM_TTL_MS
      const ticket = signed('claim', { p: port, u: landing, e: expiresAt, n: b64(randomBytes(16)) })
      return { names, port: deps.tlsPort ?? 443, claim: `${CLAIM_PATH}?t=${ticket}`, expiresAt }
    },

    request(request, response) {
      const target = targetOf(request)
      if (target === null) return false
      const url = new URL(request.url ?? '/', 'https://forward.invalid')
      if (!(request.url ?? '').startsWith('/')) {
        refuse(response, 400, 'Bad request', 'This request could not be read.')
        return true
      }
      if (url.pathname === PING_PATH) {
        // Reachability only, for the owner's app choosing a name: no body, no cookie.
        response.writeHead(204, { 'access-control-allow-origin': '*', 'cache-control': 'no-store' })
        response.end()
        return true
      }
      if (!portOk(target.port)) {
        refuse(response, 403, 'This port is not shared', 'Cookrew opens ports from 1024 up, and never its own.')
        return true
      }
      if (url.pathname === CLAIM_PATH && (request.method === 'GET' || request.method === 'HEAD')) {
        claim(request, response, target, url)
        return true
      }
      if (!sessionOk(request, target)) {
        refuse(response, 403, 'Open this from Cookrew', 'This page belongs to another machine. Open it from its card in Cookrew to see it here.')
        return true
      }
      const own = originOf(request, target)
      if (crossOrigin(request, own, false)) {
        refuse(response, 403, 'Refused', 'Another page tried to change something here.')
        return true
      }
      const headers = upstreamHeaders(request, target, own, false)
      const upstream = http.request(
        {
          method: request.method,
          path: request.url,
          headers: headers.flat(),
          createConnection: ((_: unknown, done: (error: Error | null, socket?: net.Socket) => void) => {
            dial(target.port, done)
            return undefined
          }) as unknown as http.RequestOptions['createConnection']
        },
        (answer) => {
          const out: string[] = []
          const raw = answer.rawHeaders
          for (let i = 0; i + 1 < raw.length; i += 2) {
            const key = raw[i].toLowerCase()
            if (HOP.has(key)) continue
            let value: string | null = raw[i + 1]
            if (key === 'set-cookie') value = hostOnlySetCookie(value)
            else if (key === 'location') value = rewriteLocation(value, target.port, own)
            if (value !== null) out.push(raw[i], value)
          }
          // The local server's own head, written as it came. One Node will not write (a status under 100, a
          // header it refuses) throws here, inside the answer's callback, where nobody would catch it.
          try {
            response.writeHead(answer.statusCode ?? 502, out)
          } catch {
            answer.destroy()
            response.destroy()
            return
          }
          answer.pipe(response)
          answer.on('error', () => response.destroy())
        }
      )
      upstream.on('error', () => {
        if (response.headersSent) response.destroy()
        else refuse(response, 502, 'Nothing is answering', `Nothing on this machine is listening on port ${target.port} right now.`)
      })
      response.on('close', () => upstream.destroy())
      request.pipe(upstream)
      return true
    },

    upgrade(request, socket, head) {
      const target = targetOf(request)
      if (target === null) return false
      const own = originOf(request, target)
      const deny = (status: number, text: string): true => {
        try {
          socket.write(`HTTP/1.1 ${status} ${text}\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n`)
        } catch {
          // the destroy below is the refusal
        }
        socket.destroy()
        return true
      }
      if (!(request.url ?? '').startsWith('/')) return deny(400, 'Bad Request')
      if (!portOk(target.port)) return deny(403, 'Forbidden')
      if (!sessionOk(request, target) || crossOrigin(request, own, true)) return deny(403, 'Forbidden')
      dial(target.port, (error, upstream) => {
        if (error !== null || upstream === undefined) {
          deny(502, 'Bad Gateway')
          return
        }
        const lines = [`${request.method ?? 'GET'} ${request.url} HTTP/1.1`]
        for (const [name, value] of upstreamHeaders(request, target, own, true)) lines.push(`${name}: ${value.replace(/[\r\n]/g, '')}`)
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
        if (head.length > 0) upstream.write(head)
        upstream.pipe(socket)
        socket.pipe(upstream)
        const close = (): void => {
          upstream.destroy()
          socket.destroy()
        }
        upstream.on('error', close)
        socket.on('error', close)
        upstream.on('close', close)
        socket.on('close', close)
      })
      return true
    }
  }
}

/**
 * The running gate, for the API route that mints claims (mobile-api.ts) —
 * set once by mobile-server.ts, which owns the listener and the naming.
 */
let active: ForwardGate | null = null
export const setActiveForwardGate = (gate: ForwardGate | null): void => {
  active = gate
}
export const activeForwardGate = (): ForwardGate | null => active
