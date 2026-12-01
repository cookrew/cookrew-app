import type { IncomingMessage, ServerResponse } from 'node:http'
import type { BrowserInstance } from '../browser-instance'
import { UNNAMED_VIEWER } from '../cast-viewer'
import { presentedToken } from '../mobile-http'
import { cameOverRelayLine } from '../seal-proof'
import type { ViewerWho } from '../../shared/remote-access'
import { isReplicaResourcePath, readResourceAsk } from '../../shared/replica-resources'
import type { Fetched } from './replica-fetch'

/**
 * GET /api/browser/:id/replica/res?gen=<gen>&ref=<8hex> — ONE REF'S BYTES
 * (design section 3: the resource tunnel), beside the card's replica socket and
 * let in by the same rules (replica-route.ts):
 *
 *   the switch   off, this route is not there (404) and nothing is looked up;
 *   the line     never the plain relay line (403): a picture the page shows is
 *                the page's content as much as its text is;
 *   the pairing  the owner's pairing, from the Authorization header or the
 *                query's token, as the socket checks it; the wall's read-only
 *                token is not one (401);
 *   the card     one that streams in main, that does not refuse this viewer
 *                (403), and whose replica is running: only the gen on screen
 *                has refs, and only its own (404 otherwise).
 *
 * The bytes are the card page's own (replica-fetch.ts), at most
 * REPLICA_RESOURCE_MAX (413 past it), typed as a picture, font or stylesheet,
 * and never stored by the phone's browser (no-store) or sniffed into anything
 * else (nosniff).
 */

export interface ReplicaResourceDeps {
  replicaOn(): boolean
  paired(credential: string | null): boolean
  enabled(browserId: string): boolean
  who?(credential: string | null): ViewerWho
  getInstance(browserId: string): Promise<BrowserInstance | null>
  /** The card's replica, if a phone has started one. */
  resource(browserId: string, gen: number, ref: string): Promise<Fetched> | null
}

interface Refusal {
  readonly status: number
  readonly error: string
}

const refusal = (status: number, error: string): Refusal => ({ status, error })

/** The bytes to send, or why not; every guard in the order the header names them. */
async function decide(request: IncomingMessage, url: URL, deps: ReplicaResourceDeps): Promise<Refusal | Extract<Fetched, { kind: 'ok' }>> {
  if (request.method !== 'GET') return refusal(405, 'only GET')
  // The switch first: off, nothing about the card or the caller is even read.
  if (!deps.replicaOn()) return refusal(404, 'no page replica here')
  if (cameOverRelayLine(request)) return refusal(403, 'the page replica travels sealed or direct only')
  const credential = presentedToken(request, url)
  if (!deps.paired(credential)) return refusal(401, 'the page replica is the owner’s')
  const ask = readResourceAsk(url.pathname, url.searchParams)
  if (ask === null) return refusal(400, 'not a resource ask')
  if (!deps.enabled(ask.browserId)) return refusal(404, 'no such card')
  const instance = await deps.getInstance(ask.browserId).catch(() => null)
  if (!instance) return refusal(404, 'no such card')
  if (instance.refusalFor?.(deps.who?.(credential) ?? UNNAMED_VIEWER)) return refusal(403, 'this card is not shown to this viewer')
  const got = (await deps.resource(ask.browserId, ask.gen, ask.ref)) ?? { kind: 'none' }
  if (got.kind === 'too-big') return refusal(413, 'too big for a replica')
  return got.kind === 'ok' ? got : refusal(404, 'no such resource')
}

/** Answer the request if it is a replica resource; false for any other path. */
export async function serveReplicaResource(request: IncomingMessage, response: ServerResponse, deps: ReplicaResourceDeps): Promise<boolean> {
  let url: URL
  try {
    url = new URL(request.url ?? '/', 'http://localhost')
  } catch {
    return false
  }
  if (!isReplicaResourcePath(url.pathname)) return false
  const got = await decide(request, url, deps)
  if ('status' in got) {
    response.writeHead(got.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify({ error: got.error }))
    return true
  }
  response
    .writeHead(200, {
      'content-type': got.type,
      'content-length': got.body.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      // Opened on its own, it is a picture or a stylesheet and nothing runs.
      'content-security-policy': "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'",
      'referrer-policy': 'no-referrer'
    })
    .end(got.body)
  return true
}
