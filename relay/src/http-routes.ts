import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import { v2Json } from './answer'
import type { CanvasRelay } from './canvas'
import { relayRefuse } from './copy'

/**
 * WHAT EACH LISTENER ANSWERS.
 *
 *   https   the relay's own paths (canvas.ts), GET /v1/health, and GET
 *           /v1/turn when the relay runs TURN (turn/route.ts). Nothing else.
 *   http    a 301 to the same path on the public origin, for everything.
 *           Certificates are renewed outside this process (README), so no
 *           ACME path is carved out.
 *   health  loopback only: /health for a supervisor, /metrics for a person.
 */

const urlOf = (request: IncomingMessage): URL | null => {
  try {
    return new URL(request.url ?? '/', 'https://relay.invalid')
  } catch {
    return null
  }
}

/** Nothing a handler throws may reach the server: one bad request must not end every line. */
const guarded =
  (name: string, log: (message: string) => void, handler: RequestListener): RequestListener =>
  (request, response) => {
    try {
      handler(request, response)
    } catch (error) {
      log(`${name}: a request failed (${error instanceof Error ? error.message : String(error)})`)
      if (!response.headersSent) v2Json(response, 500, { error: 'internal', message: 'Something went wrong on the relay.' })
      else if (!response.writableEnded) response.destroy()
    }
  }

export function publicHandler(deps: {
  readonly relay: CanvasRelay
  readonly version: string
  readonly log: (message: string) => void
  /** /v1/turn; null when the relay runs no TURN, and the path is then not there at all. */
  readonly turn: RequestListener | null
}): RequestListener {
  return guarded('https', deps.log, (request: IncomingMessage, response: ServerResponse) => {
    const url = urlOf(request)
    if (url === null) {
      relayRefuse(response, 404, 'not_found')
      return
    }
    if (url.pathname === '/v1/health') {
      if (request.method === 'GET' || request.method === 'HEAD') v2Json(response, 200, { ok: true, version: deps.version })
      else relayRefuse(response, 405, 'method_not_allowed')
      return
    }
    if (url.pathname === '/v1/turn' && deps.turn !== null) {
      deps.turn(request, response)
      return
    }
    const parts = url.pathname.split('/').filter(Boolean)
    if (deps.relay.handle(request, response, parts, url)) return
    relayRefuse(response, 404, 'not_found')
  })
}

export function redirectHandler(publicOrigin: string, log: (message: string) => void): RequestListener {
  return guarded('http', log, (request, response) => {
    const url = urlOf(request)
    // Prefixed by the origin, so no path can turn this into a redirect elsewhere.
    const location = `${publicOrigin}${url === null ? '/' : `${url.pathname}${url.search}`}`
    response.writeHead(301, { location, 'content-length': '0', 'cache-control': 'no-store', connection: 'close' })
    response.end()
  })
}

export function healthHandler(deps: {
  readonly version: string
  readonly metrics: () => unknown
  /** coturn's state, or "off". The relay is healthy whatever it is: TURN failing does not stop a line. */
  readonly turnState: () => string
  readonly log: (message: string) => void
}): RequestListener {
  return guarded('health', deps.log, (request, response) => {
    const url = urlOf(request)
    if (request.method !== 'GET' || url === null) {
      v2Json(response, 405, { error: 'method_not_allowed' })
      return
    }
    if (url.pathname === '/health') v2Json(response, 200, { ok: true, version: deps.version, turn: deps.turnState() })
    else if (url.pathname === '/metrics') v2Json(response, 200, deps.metrics())
    else v2Json(response, 404, { error: 'not_found' })
  })
}
