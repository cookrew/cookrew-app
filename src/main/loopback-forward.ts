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
 * HTTP only: a websocket (a dev server's hot reload) is not carried yet, and an event
 * stream comes one event per answer (sseCut, below).
 */

import http from 'node:http'

export const LOOPBACK_BODY_MAX = 20 * 1024 * 1024
export const LOOPBACK_TIMEOUT_MS = 30_000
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
  // A space, a control character or one past latin1: Node refuses to build such a request (it throws).
  if (!METHODS.has(method) || !path.startsWith('/') || path.startsWith('//') || path.length > 8192 || /[^\u0021-\u00ff]/.test(path)) return null
  if (!Array.isArray(r.headers) || r.headers.length > 200) return null
  const headers: [string, string][] = []
  for (const h of r.headers) {
    if (!Array.isArray(h) || h.length !== 2 || typeof h[0] !== 'string' || typeof h[1] !== 'string' || /[\r\n]/.test(h[0] + h[1])) return null
    headers.push([h[0], h[1]])
  }
  if (r.body !== undefined && typeof r.body !== 'string') return null
  return { method, path, headers, ...(typeof r.body === 'string' ? { body: r.body } : {}) }
}

/** The page's request headers for this Mac's port: less the hop-by-hop ones, its own host and length. */
export function upstreamHeaders(port: number, sent: LoopbackRequest['headers'], body: Buffer | null): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of sent) {
    const key = name.toLowerCase()
    if (DROP.has(key)) continue
    const had = headers[key]
    headers[key] = had === undefined ? value : Array.isArray(had) ? [...had, value] : [had, value]
  }
  headers.host = `127.0.0.1:${port}`
  if (body) headers['content-length'] = String(body.length)
  return headers
}

/** The answer's headers for the phone: rawHeaders keeps every Set-Cookie apart, and the server's own content-encoding with its bytes. */
export function answerHeaders(raw: readonly string[]): [string, string][] {
  const out: [string, string][] = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (!DROP.has(raw[i].toLowerCase())) out.push([raw[i], raw[i + 1]])
  }
  return out
}

/**
 * AN EVENT STREAM OVER A ONE-ANSWER LINE (owner 12-18, L281: the coboard stayed blank on the
 * phone). The line to the phone carries whole answers, and an SSE answer never ends, so the
 * page waited forever. The forward answers with the events that came in a burst with the
 * stream's first data event (a server writes its opening state at once, often as several
 * events: the Note host's skin, then the sheet), after a `retry:` that has the page's
 * EventSource come back in SSE_RETRY_MS for the next: the page stays live, a couple of
 * seconds behind. A stream the server compressed cannot be cut, and is left as any answer.
 */
export const SSE_RETRY_MS = 2000
/** How long after the first data event the rest of its burst may come. */
const SSE_BURST_MS = 150
/** The longest the forward waits for a first data event. */
const SSE_FIRST_EVENT_MS = 10_000

function isPlainEventStream(headers: http.IncomingHttpHeaders): boolean {
  const type = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  const encoding = String(headers['content-encoding'] ?? 'identity').trim().toLowerCase()
  return type === 'text/event-stream' && (encoding === '' || encoding === 'identity')
}

/** The ends of the stream's whole events (past each one's blank line), and whether each has a data line. */
function eventEnds(text: string): { end: number; data: boolean }[] {
  const blank = /\r\n\r\n|\n\n|\r\r/g
  const out: { end: number; data: boolean }[] = []
  let start = 0
  for (let m = blank.exec(text); m; m = blank.exec(text)) {
    out.push({ end: m.index + m[0].length, data: /^data(:|$)/m.test(text.slice(start, m.index)) })
    start = m.index + m[0].length
  }
  return out
}

/** Where the stream's first event with a data line ends; 0 while it has not come. */
export function firstDataEventEnd(text: string): number {
  return eventEnds(text).find((e) => e.data)?.end ?? 0
}

/** The stream's whole events (all its bytes when none is whole), after a retry line. */
export function sseCut(bytes: Buffer): Buffer {
  const text = bytes.toString('utf8')
  const end = eventEnds(text).at(-1)?.end ?? 0
  const kept = end > 0 ? Buffer.from(text.slice(0, end), 'utf8') : bytes
  return Buffer.concat([Buffer.from(`retry: ${SSE_RETRY_MS}\n\n`), kept])
}

/** Ask this Mac's 127.0.0.1:<port>; redirects are the page's to follow, as a browser would. */
export function forwardLoopback(port: number, req: LoopbackRequest, request: typeof http.request = http.request): Promise<LoopbackAnswer | LoopbackRefusal> {
  const body = req.body ? Buffer.from(req.body, 'base64') : null
  if (body && body.length > LOOPBACK_BODY_MAX) return Promise.resolve({ error: 'too_large', status: 413 })
  const headers = upstreamHeaders(port, req.headers, body)
  return new Promise((resolve) => {
    let settled = false
    const done = (out: LoopbackAnswer | LoopbackRefusal): void => {
      if (!settled) {
        settled = true
        resolve(out)
      }
    }
    const out = request({ host: '127.0.0.1', port, method: req.method, path: req.path, headers, timeout: LOOPBACK_TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      const answer = (body: Buffer): LoopbackAnswer => ({ status: res.statusCode ?? 502, headers: answerHeaders(res.rawHeaders), body: body.toString('base64') })
      const stream = isPlainEventStream(res.headers)
      // An event stream never ends: answer with the first data event's burst, or what came by the cap.
      let cap = stream ? setTimeout(() => cut(), SSE_FIRST_EVENT_MS) : undefined
      let burst = false
      const cut = (): void => {
        clearTimeout(cap)
        res.destroy()
        done(answer(sseCut(Buffer.concat(chunks))))
      }
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > LOOPBACK_BODY_MAX) {
          clearTimeout(cap)
          res.destroy()
          done({ error: 'too_large', status: 502 })
          return
        }
        chunks.push(chunk)
        if (stream && !burst && firstDataEventEnd(Buffer.concat(chunks).toString('utf8')) > 0) {
          burst = true
          clearTimeout(cap)
          cap = setTimeout(() => cut(), SSE_BURST_MS)
        }
      })
      res.on('end', () => {
        clearTimeout(cap)
        done(answer(stream ? sseCut(Buffer.concat(chunks)) : Buffer.concat(chunks)))
      })
      res.on('error', () => {
        clearTimeout(cap)
        done({ error: 'unreachable', status: 502 })
      })
    })
    out.on('timeout', () => {
      out.destroy()
      done({ error: 'timeout', status: 504 })
    })
    out.on('error', () => done({ error: 'unreachable', status: 502 }))
    out.end(body ?? undefined)
  })
}
