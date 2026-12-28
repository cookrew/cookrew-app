import type http from 'node:http'
import { timingSafeEqual, createHash } from 'node:crypto'
import { createGzip, constants as zlibConstants, type Gzip } from 'node:zlib'
import type { JsonAnswer } from './canvas-json'
import { acceptsGzip, etagParamOf, sendBody, sendTagged, validatorOf } from './http-compress'
import { createEventGzip } from './event-gzip'
import { packedOpeningFrame } from './opening-snapshot'
import { carriesSealProof } from './seal-proof'

/** Small HTTP helpers shared by the mobile server's route modules. */

/**
 * What the client will accept, taken from the response's own request.
 *
 * Reading it here rather than threading it through means 88 call sites did
 * not have to change to get compression — and none of them can forget to.
 */
function acceptEncodingOf(response: http.ServerResponse): string | string[] | undefined {
  return response.req?.headers['accept-encoding']
}

/** An answer to a page that keeps its own tag (`?etag=`) is not for the browser to keep as well. */
const jsonHeaders = (response: http.ServerResponse): Record<string, string> => ({
  'content-type': 'application/json',
  ...(etagParamOf(response.req) !== null ? { 'cache-control': 'no-store' } : {})
})

export function respondJson(
  response: http.ServerResponse,
  status: number,
  body: unknown
): void {
  respondJsonText(response, status, JSON.stringify(body ?? null))
}

/** Bytes made earlier, under their own hash: a client that holds them pays, and costs, nothing. */
export function respondJsonAnswer(response: http.ServerResponse, { body, tag }: JsonAnswer): void {
  sendTagged(response, jsonHeaders(response), body, acceptEncodingOf(response), tag, validatorOf(response.req))
}

/** `respondJson` for an answer that holds what its caller sent: inside a seal it is not compressed at all. */
export function respondJsonEchoing(response: http.ServerResponse, status: number, body: unknown): void {
  const sealed = response.req !== undefined && carriesSealProof(response.req)
  sendJson(response, status, JSON.stringify(body ?? null), sealed ? undefined : acceptEncodingOf(response))
}

/** `respondJson` for a body that is JSON already. */
export function respondJsonText(response: http.ServerResponse, status: number, json: string): void {
  sendJson(response, status, json, acceptEncodingOf(response))
}

function sendJson(response: http.ServerResponse, status: number, json: string, acceptEncoding: string | string[] | undefined): void {
  // No access-control-allow-origin (C2): the phone UI is served same-origin
  // by this very server, so CORS is unneeded — and a wildcard let any web
  // page in any browser read transcripts and drive mutating routes.
  //
  // Compressed because these are not small: /api/state measured 230 KB and
  // /api/agents 149 KB on a working canvas, and both give up three quarters
  // of themselves. Over a relayed tailnet that is the difference between a
  // canvas that appears and one that is still arriving.
  sendBody(
    response,
    status,
    jsonHeaders(response),
    Buffer.from(json),
    acceptEncoding,
    // The client's revalidation, when it sent one: the same canvas it last
    // saw is a 304, not another 750 KB.
    // In a header or, from a browser page, in the address (http-compress.ts · validatorOf).
    { ifNoneMatch: validatorOf(response.req) }
  )
}

/**
 * Pairing-token check for mutating mobile routes (C1): the desktop surfaces
 * the token once (as `?token=` on the pairing URL) and clients send it back
 * as `Authorization: Bearer <token>` — or as `?token=` for clients that
 * cannot set headers. Compared constant-time; a missing/short candidate
 * never matches.
 */
/**
 * The Authorization bearer, and nothing else.
 *
 * Split out from `presentedToken` because the query half is an EXCEPTION with
 * one reason — `EventSource` cannot set a header (auth-gate.ts · tokenParam)
 * — and a route that can set one has no business inheriting it. A token in a
 * URL is a token in the server log, the `Referer`, the address bar of a
 * screenshot and the shell history; the two shapes are not interchangeable
 * and the reader is the honest place to say so.
 */
export function bearerToken(request: Pick<http.IncomingMessage, 'headers'>): string | null {
  const header = request.headers.authorization
  return typeof header === 'string' && header.startsWith('Bearer ')
    ? header.slice('Bearer '.length)
    : null
}

/** The credential this request is presenting, header first, then the query. */
export function presentedToken(
  request: Pick<http.IncomingMessage, 'headers'>,
  url: URL
): string | null {
  return bearerToken(request) ?? url.searchParams.get('token')
}

/**
 * Is this request carrying the pairing credential?
 *
 * `extra` is the SECOND door: each admitted phone now holds its own companion
 * token rather than a copy of the one global one. Both are checked here so
 * every route that was gated stays gated by the same call — a per-device token
 * that only worked on some routes would be a phone that half works, which is
 * harder to diagnose than one that does not work at all.
 */
export function pairingAuthorized(
  request: Pick<http.IncomingMessage, 'headers'>,
  url: URL,
  token: string,
  extra?: (candidate: string) => boolean
): boolean {
  return tokenAccepted(presentedToken(request, url), token, extra)
}

/**
 * The same comparison, for a caller that already holds the credential.
 *
 * The WebSocket upgrade is the one: it carries `?token=` on the handshake URL
 * (a browser cannot set a header on `new WebSocket`), and it needs the same
 * answer this gate gives every ordinary route — one rule, compared one way,
 * constant-time, so a socket cannot be authenticated more loosely than a GET.
 */
export function tokenAccepted(
  candidate: string | null,
  token: string,
  extra?: (candidate: string) => boolean
): boolean {
  if (!candidate) return false
  const a = Buffer.from(candidate)
  const b = Buffer.from(token)
  if (a.length === b.length && timingSafeEqual(a, b)) return true
  return extra?.(candidate) ?? false
}

/** Bodies already read, to be checked against a signature (watch-signed.ts): the route reads them from here. */
const heldBodies = new WeakMap<http.IncomingMessage, Buffer>()
export const holdBody = (request: http.IncomingMessage, body: Buffer): void => void heldBodies.set(request, body)

export function readBody(request: http.IncomingMessage, limit = 1_000_000): Promise<string> {
  const held = heldBodies.get(request)
  if (held) return held.length > limit ? Promise.reject(new Error('Body too large')) : Promise.resolve(held.toString('utf8'))
  return new Promise((resolve, reject) => {
    let data = ''
    request.on('data', (chunk) => {
      data += chunk
      if (data.length > limit) {
        reject(new Error('Body too large'))
        // Rejecting alone left the request streaming into a string that was
        // already over the limit — the caller had given up but the memory
        // kept growing.
        request.destroy()
      }
    })
    request.on('end', () => resolve(data))
    request.on('error', reject)
  })
}

/**
 * Read a request body as BYTES.
 *
 * Uploads used to arrive as base64 inside JSON, which meant a 20 MB photo was
 * built up as a 27 MB JavaScript string one chunk at a time and then handed to
 * JSON.parse — on the Electron MAIN process, so the whole app stopped until it
 * finished. Collecting buffers costs neither the 33% inflation nor the parse.
 *
 * The cap is counted in real bytes and enforced as they arrive, so an
 * oversized upload is cut off mid-flight rather than after it has all landed.
 */
export function readBytes(request: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('Body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

export async function readJson<T>(request: http.IncomingMessage, limit?: number): Promise<T> {
  const raw = await readBody(request, limit)
  return JSON.parse(raw || '{}') as T
}

export type SseSend = (event: string, data: unknown) => void

/** The emitter, and the stream's end and backlog: a compressor in between holds bytes the response does not know of. */
export interface SseStream extends SseSend {
  /**
   * An event that is a picture and nothing else. On a stream of pictures inside a seal it is packed; what is sent
   * the ordinary way there is stored (event-gzip.ts). Everywhere else the two are the same.
   */
  readonly picture: SseSend
  /** The whole workspace at open. The route checks eligibility before asking to pack it. */
  readonly openingWorkspace: (data: unknown, packed: boolean) => void
  /** Ends the stream after all that was sent. `response.end()` drops what the compressor still holds. */
  readonly end: () => void
  /** Bytes sent and not yet taken by the reader's line. */
  readonly backlog: () => number
  /** Calls `resumed` once, when a backlog has gone. */
  readonly drained: (resumed: () => void) => void
}

/**
 * The app asks for the live view's pictures compressed by this header, not `accept-encoding`: a machine older
 * than it compresses when asked and then loses the last words of a stream it ends, so there it has to stay plain
 * (core/console/inflate.go · streamGzipHeader). It says STREAM_GZIP_EVENT. Apps of 0.8.397 to 0.8.407 say `1`
 * and are answered the same way; the word changed because 0.8.397 and 0.8.398 answer a `1` with one window for
 * the whole stream. They do not know the new one, and stay plain.
 */
export const STREAM_GZIP_HEADER = 'x-cookrew-stream-gzip'
export const STREAM_GZIP_EVENT = 'event'

/** What a route says of its stream. `pictures`: its events are pictures, which may be compressed inside a seal. */
export interface StreamKind {
  readonly pictures?: boolean
}

/**
 * HOW A STREAM IS COMPRESSED FOR THIS READER: a full flush after each event (each by itself), a sync flush (one
 * window from event to event), or null, plain.
 *
 * A seal hides words and not lengths, and compression makes a length depend on the words. An event that holds
 * words an outsider chooses (a page's title in a card) beside private ones, sent again as the outsider changes
 * them, says by its length when a guess matched: a window tells it between events, and a flush after each event
 * does not stop it inside one. So inside a seal only a stream its ROUTE says is pictures is compressed, and of
 * its events only the pictures, each by itself (event-gzip.ts): there compression takes back base64's third (12
 * chunks of 60 KB: 75.8 % of their size). A header alone turns nothing on. Told by the seal's proof, not by what
 * the reader offers: the page's sealed client offers gzip on every request. A reader outside a seal that offers
 * gzip keeps the window, which is what makes a snapshot sent again small.
 */
export function streamFlush(request: Pick<http.IncomingMessage, 'headers'> | undefined, { pictures = false }: StreamKind = {}): number | null {
  if (request === undefined) return null
  const word = request.headers[STREAM_GZIP_HEADER]
  if (pictures && (word === STREAM_GZIP_EVENT || word === '1')) return zlibConstants.Z_FULL_FLUSH
  if (carriesSealProof(request)) return null
  return acceptsGzip(request.headers['accept-encoding']) ? zlibConstants.Z_SYNC_FLUSH : null
}

/**
 * Events whose payload is a WHOLE snapshot of some state, so an identical
 * consecutive one carries no information at all.
 *
 * Measured over 30 s on a working canvas: 44 `board` pushes, 2 distinct —
 * 140 KB spent re-sending a board that had not changed. `activity` is
 * deliberately absent; those are per-terminal notifications and every one of
 * the 102 observed differed.
 */
const SNAPSHOT_EVENTS = new Set(['board', 'workspace', 'workspaces', 'route'])

/**
 * Switch a response into a Server-Sent-Events stream. Returns the emitter;
 * register cleanup via `request.on('close', ...)` at the call site.
 *
 * The stream is gzipped when the client allows it (streamFlush: inside a seal, pictures alone). That matters more here
 * than anywhere else: a compressor's window remembers what it already sent,
 * and this stream re-sends whole snapshots — including agent prompt text that
 * never changes between pushes. 557 KB of 30 s traffic became 87 KB without
 * changing a single payload. Every event is flushed with Z_SYNC_FLUSH, which
 * ends a deflate block so the phone can decode it the moment it lands; without
 * that the events would sit in the compressor and the UI would look frozen.
 */
/**
 * Idle keepalive. Long enough to be nearly free, short enough to beat the
 * intermediaries that drop a silent connection — iOS is the aggressive one.
 *
 * AND A PULSE THE PAGE CAN SEE. It used to be a comment (`:hb`), which keeps a
 * connection warm but which EventSource never hands to the page — so a
 * stream whose path died without a reset (Tailscale going down under it, a
 * phone changing networks) looked open for ever and the transcript simply
 * stopped. As a named event (`hb`) the phone can time it: a stream silent for
 * several beats is dead, whatever its readyState says (renderer
 * stream-watch.ts). Pages that do not listen for `hb` never see it.
 */
export const SSE_HEARTBEAT_MS = 10_000
export const SSE_HEARTBEAT_FRAME = 'event: hb\ndata: 1\n\n'

/**
 * A COMPRESSOR'S OUTPUT INTO ITS ANSWER, NEVER INTO ONE THE SERVER HAS ENDED. `pipe` does not look: a piece the
 * compressor still held when the answer was ended (its work is done on another thread) was written after the
 * end, which Node answers with an 'error' on the answer. Here each piece is looked at first. A reader slower
 * than the compressor holds it back, and the compressor's end ends the answer, both as `pipe` did.
 */
export function pipeInto(gzip: Gzip, response: http.ServerResponse): void {
  gzip.on('data', (chunk: Buffer) => {
    if (response.writableEnded || response.destroyed) {
      gzip.destroy()
      return
    }
    if (response.write(chunk)) return
    gzip.pause()
    response.once('drain', () => gzip.resume())
  })
  gzip.once('end', () => {
    if (!response.writableEnded && !response.destroyed) response.end()
  })
}

export function startSse(response: http.ServerResponse, kind?: StreamKind): SseStream {
  const flush = streamFlush(response.req, kind)
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    // `origin` beside `accept-encoding`: `writeHead` replaces what the CORS
    // gate set, and a stream whose allow-origin varies must say so.
    ...(flush !== null ? { 'content-encoding': 'gzip', vary: 'accept-encoding, origin' } : {})
  })

  const byEvent = flush === zlibConstants.Z_FULL_FLUSH ? createEventGzip() : null
  if (byEvent) response.write(byEvent.head)
  const gzip = flush !== null && !byEvent ? createGzip() : null
  if (gzip) {
    pipeInto(gzip, response)
    // The response outliving its compressor, or the reverse, leaks one per
    // phone that backgrounds the page. iOS reaps those connections often.
    response.on('close', () => gzip.destroy())
    gzip.on('error', () => response.destroy())
  }
  // A STREAM THE SERVER ENDED IS NOT WRITTEN TO AGAIN. `end()` on an answer whose reader has stalled does
  // not close it until its bytes are out, so the beat below and a route's own events could still come here
  // (a guest taken off a room, a line a returning phone took over). Node answers a write after the end with
  // an 'error' on the answer; nobody listened for one, and an error nobody hears is an uncaught exception,
  // which ends the daemon and every agent's turn.
  const over = (): boolean => response.writableEnded || response.destroyed || (gzip !== null && (gzip.writableEnded || gzip.destroyed))
  // And one that got past the look all the same is heard here: the stream is let go, nothing else is.
  response.on('error', () => response.destroy())
  const write = (frame: string, picture = false): void => {
    if (over()) return
    if (byEvent) {
      response.write(picture ? byEvent.picture(frame) : byEvent.stored(frame))
      return
    }
    if (!gzip || flush === null) {
      response.write(frame)
      return
    }
    gzip.write(frame)
    gzip.flush(flush)
  }

  write(':ok\n\n')

  // The heartbeat lives HERE, not at the call sites.
  //
  // It used to be `setInterval(() => response.write(':hb\n\n'), 25000)` next to
  // each stream. Once the stream is compressed, `response` is the compressor's
  // OUTPUT — so that wrote plaintext into the middle of a gzip byte stream and
  // the phone's decoder gave up. Measured: a terminal stream delivered 4096
  // bytes, then nothing, and no heartbeat ever arrived. The transcript looked
  // frozen until EventSource noticed, reconnected, and died again 25 s later.
  //
  // A call site cannot make that mistake if it never touches the response.
  const heartbeat = setInterval(() => {
    // Ended and not yet closed: there is nothing left to keep alive.
    if (over()) clearInterval(heartbeat)
    else write(SSE_HEARTBEAT_FRAME)
  }, SSE_HEARTBEAT_MS)
  heartbeat.unref()
  response.on('close', () => clearInterval(heartbeat))

  /** Digest of the last payload per snapshot event, to drop exact repeats. */
  const lastSnapshot = new Map<string, string>()
  const post = (event: string, data: unknown, framed: (payload: string) => string): void => {
    const payload = JSON.stringify(data)
    if (SNAPSHOT_EVENTS.has(event)) {
      const digest = createHash('sha1').update(payload).digest('base64')
      if (lastSnapshot.get(event) === digest) return
      lastSnapshot.set(event, digest)
    }
    write(framed(payload))
  }
  const plainly = (event: string) => (payload: string): string => `event: ${event}\ndata: ${payload}\n\n`
  // Handed to many callers: it takes an event and its data, and nothing that could pack one.
  const send: SseSend = (event, data) => post(event, data, plainly(event))
  const openingWorkspace = (data: unknown, packed: boolean): void =>
    post('workspace', data, (payload) => (packed ? packedOpeningFrame('workspace', payload) : null) ?? plainly('workspace')(payload))
  return Object.assign(send, {
    picture: (event: string, data: unknown) => write(plainly(event)(JSON.stringify(data)), true),
    openingWorkspace,
    end: () => {
      if (over()) return
      if (byEvent) response.end(byEvent.end())
      else (gzip ?? response).end()
    },
    backlog: () => response.writableLength + (gzip === null ? 0 : gzip.writableLength + gzip.readableLength),
    // The compressor's own: the response drains while the compressor is still full.
    drained: (resumed: () => void) => void (gzip ?? response).once('drain', resumed)
  })
}

/**
 * Hold keep-alive sockets open long enough to span a reader's pause.
 *
 * Node's 5s default is tuned for servers behind a fronting proxy; this one
 * has none, and its client TYPES INTERMITTENTLY. Every pause longer than the
 * window closed the connection, so the next keystroke paid a fresh TCP+TLS
 * handshake — over a relayed tailnet (round trips 300ms–2.5s) that is the
 * difference between an echo and a stall, and it read as "the terminal is
 * laggy" when the pty itself answered instantly. headersTimeout stays above
 * keepAliveTimeout: Node documents an ECONNRESET race for reused sockets
 * torn down between those two clocks.
 */
export function holdSocketsOpen(server: http.Server): void {
  server.keepAliveTimeout = 75_000
  server.headersTimeout = 80_000
}
