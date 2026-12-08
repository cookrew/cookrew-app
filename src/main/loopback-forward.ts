/**
 * THE MAC'S LOOPBACK, ON THE OWNER'S PHONE (owner 12-08: a page an agent opened at
 * http://127.0.0.1:<port> must open on the phone too, at home and away; 「按这个方向继续吧」).
 *
 * The phone app (native/phone_loopback.go) serves 127.0.0.1:<port> ON THE PHONE and hands
 * each request to the console, which sends it here over the line it already has to
 * this Mac (direct at home, the sealed relay away). This answers it from this Mac's
 * own 127.0.0.1:<port>, so the page keeps its origin, its paths and its cookies.
 *
 *   POST /api/loopback/<port>   {method, path, headers, body?}  →  {status, headers, body}
 *                               bodies in base64; the owner's devices only, never
 *                               on the plain relay line (mobile-api.ts checks)
 *
 * Only this Mac's loopback, and never the port the phone API itself listens on (a
 * request forwarded to it would be the phone's own pairing walking in a second time).
 * HTTP only: a websocket (a dev server's hot reload) is not carried yet.
 */

import http from 'node:http'

export const LOOPBACK_BODY_MAX = 20 * 1024 * 1024
const TIMEOUT_MS = 30_000
/** Hop-by-hop and framing headers: the forward sets its own. */
const DROP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'content-length', 'proxy-authorization'])

export interface LoopbackRequest {
  readonly method: string
  /** The path and query, starting with "/". */
  readonly path: string
  readonly headers: readonly (readonly [string, string])[]
  /** base64; absent for no body. */
  readonly body?: string
}

export interface LoopbackAnswer {
  readonly status: number
  readonly headers: [string, string][]
  /** base64 */
  readonly body: string
}

export type LoopbackRefusal = { readonly error: 'bad_port' | 'bad_request' | 'too_large' | 'unreachable' | 'timeout'; readonly status: number }

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** A port this Mac may forward to: a user port, and not one of Cookrew's own. */
export function loopbackPortAllowed(port: number, own: readonly number[]): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && !own.includes(port)
}

/** The request as it came from the phone, checked; null when it is not one. */
export function readLoopbackRequest(raw: unknown): LoopbackRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const method = typeof r.method === 'string' ? r.method.toUpperCase() : ''
  const path = typeof r.path === 'string' ? r.path : ''
  if (!METHODS.has(method) || !path.startsWith('/') || path.startsWith('//') || path.length > 8192 || /[\r\n]/.test(path)) return null
  if (!Array.isArray(r.headers) || r.headers.length > 200) return null
  const headers: [string, string][] = []
  for (const h of r.headers) {
    if (!Array.isArray(h) || h.length !== 2 || typeof h[0] !== 'string' || typeof h[1] !== 'string' || /[\r\n]/.test(h[0] + h[1])) return null
    headers.push([h[0], h[1]])
  }
  if (r.body !== undefined && typeof r.body !== 'string') return null
  return { method, path, headers, ...(typeof r.body === 'string' ? { body: r.body } : {}) }
}

/** Ask this Mac's 127.0.0.1:<port>; redirects are the page's to follow, as a browser would. */
export function forwardLoopback(port: number, req: LoopbackRequest, request: typeof http.request = http.request): Promise<LoopbackAnswer | LoopbackRefusal> {
  const body = req.body ? Buffer.from(req.body, 'base64') : null
  if (body && body.length > LOOPBACK_BODY_MAX) return Promise.resolve({ error: 'too_large', status: 413 })
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of req.headers) {
    const key = name.toLowerCase()
    if (DROP.has(key)) continue
    const had = headers[key]
    headers[key] = had === undefined ? value : Array.isArray(had) ? [...had, value] : [had, value]
  }
  headers.host = `127.0.0.1:${port}`
  if (body) headers['content-length'] = String(body.length)
  return new Promise((resolve) => {
    let settled = false
    const done = (out: LoopbackAnswer | LoopbackRefusal): void => {
      if (!settled) {
        settled = true
        resolve(out)
      }
    }
    const out = request({ host: '127.0.0.1', port, method: req.method, path: req.path, headers, timeout: TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > LOOPBACK_BODY_MAX) {
          res.destroy()
          done({ error: 'too_large', status: 502 })
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        const answer: [string, string][] = []
        // rawHeaders keeps every Set-Cookie apart, and the server's own content-encoding with its bytes.
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
          const key = res.rawHeaders[i].toLowerCase()
          if (!DROP.has(key)) answer.push([res.rawHeaders[i], res.rawHeaders[i + 1]])
        }
        done({ status: res.statusCode ?? 502, headers: answer, body: Buffer.concat(chunks).toString('base64') })
      })
      res.on('error', () => done({ error: 'unreachable', status: 502 }))
    })
    out.on('timeout', () => {
      out.destroy()
      done({ error: 'timeout', status: 504 })
    })
    out.on('error', () => done({ error: 'unreachable', status: 502 }))
    out.end(body ?? undefined)
  })
}
