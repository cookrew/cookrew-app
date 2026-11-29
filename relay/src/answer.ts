import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * HOW THE RELAY ANSWERS, and the one origin rule it shares with the registry.
 *
 * These were the registry's (v2-http.ts) and moved here so the relay can be
 * lifted out on its own: the registry re-exports them, so it depends on the
 * relay and never the reverse.
 */

export const PRIVATE: Record<string, string> = {
  'cache-control': 'private, no-store',
  vary: 'cookie, authorization'
}

export function v2Json(
  response: ServerResponse,
  code: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.byteLength),
    ...PRIVATE,
    ...headers
  })
  response.end(payload)
}

/**
 * A COOKIE-CARRIED WRITE FROM ANOTHER SITE IS NOT THIS PERSON'S WISH.
 *
 * SameSite=Lax already keeps the cookie off a cross-site POST in every browser
 * that honours it. This is the second lock: an Origin that is not ours on a
 * write is refused outright. Absent Origin is allowed, because that is what a
 * desktop app and a curl look like — and neither of them carries a cookie a
 * browser attached on somebody's behalf.
 */
export function sameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin
  // A literal `null` origin is NOT "no origin": it is a sandboxed frame, a
  // data: document or a file:// page — every one of them a context that
  // should not be able to spend somebody's cookie.
  if (origin === 'null') return false
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}
