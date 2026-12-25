/**
 * THE OWNER'S OWN DOOR (owner 2026-12-25: 「本机访问另一台机器，本机访问本机，本机访问沙箱；
 * 手机访问机器A、机器B；console访问机器A、机器B：这些的体验都要完全一致」).
 *
 * A phone, the console and another machine of the account all read and drive
 * this machine through ONE surface: the HTTP API (mobile-server.ts · handle).
 * The owner's own window used a second one, a channel per operation
 * (ipcMain.handle), so every operation existed twice, and the two drifted: a
 * workspace renamed from a phone did not rename its terminal host's, a watch
 * unpaired from the console kept its seal keys.
 *
 * This is that same HTTP API for the owner's window. A request the window hands
 * over the owner link (`machine-own:fetch`) is answered by the very handler
 * the listeners run, IN PROCESS:
 *
 *   no port   the request crosses a pair of in-memory streams injected into an
 *             http.Server that never listens, so it does not depend on the
 *             phone's port being free, and nothing on a network reaches it
 *   no token  the owner link is a pipe nothing else can connect to
 *             (daemon/owner-link.ts); a request that came through this door is
 *             known by the stream it arrived on (fromOwnerDoor), which no
 *             caller can forge in a header
 *
 * To every check below it the request is this machine talking to itself: its
 * peer reads as loopback, it carries no relay marker and no Origin. So an
 * operation moved to this door is answered for the owner's window exactly as
 * for a paired phone, by one handler, and what must differ for the owner's
 * window (its focus is the machine's focus) is written once, where
 * fromOwnerDoor is asked.
 */
import http from 'node:http'
import { Duplex, Readable } from 'node:stream'
import type net from 'node:net'

/** The owner link's channel for a request, and the port its answer comes back on (as the guest's door). */
export const OWNER_DOOR_CHANNEL = 'machine-own:fetch'
export const OWNER_DOOR_PORT = 'machine-own:port'
/** Asked by the window before its first request: answered once the door's channel is heard. */
export const OWNER_DOOR_READY = 'machine-own:ready'

/**
 * The most the door takes as a request's body. No relay stands on this road, only one line of
 * the owner link, where the bytes cross as base64 (daemon/owner-link.ts · MAX_LINE): what a
 * channel carried, an attachment saved from the window, still fits (native/core/source/own.go ·
 * OwnBodyMax).
 */
export const OWNER_DOOR_BODY_MAX = 44 * 1024 * 1024

/** The door's scheme: `cookrew-own://this/api/…` is this machine's `/api/…`. */
export const OWNER_DOOR_SCHEME = 'cookrew-own'
/** The one host the door answers at; the address names no machine because there is only this one. */
export const OWNER_DOOR_HOST = 'this'

/** The streams the door's requests arrive on. */
const ownerSockets = new WeakSet<object>()

/** Did this request come through the owner's own door? Never true for a request off a listener. */
export const fromOwnerDoor = (request: { socket?: object | null }): boolean =>
  request.socket !== null && request.socket !== undefined && ownerSockets.has(request.socket)

/** The `/api/…` path and query an own-door address names, or null when it is not one. */
export function ownerDoorPathOf(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== `${OWNER_DOOR_SCHEME}:` || parsed.host !== OWNER_DOOR_HOST) return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.pathname !== '/api' && !parsed.pathname.startsWith('/api/')) return null
  return `${parsed.pathname}${parsed.search}`
}

/**
 * Two ends of one line, in memory: what is written to one is read from the
 * other. `stream.duplexPair` is this, from Node 22.6; the daemon's tests run on
 * an older one.
 */
function memoryLine(): [Duplex, Duplex] {
  let a: Duplex
  let b: Duplex
  const end = (other: () => Duplex): Duplex =>
    new Duplex({
      read() {
        // Data is pushed by the other end's write: nothing to pull.
      },
      write(chunk: Buffer, _encoding, done) {
        other().push(chunk)
        done()
      },
      final(done) {
        other().push(null)
        done()
      },
      destroy(error, done) {
        // One end going takes the other with it: a request let go ends its answer's stream.
        const peer = other()
        if (!peer.destroyed) peer.destroy()
        done(error)
      }
    })
  a = end(() => b)
  b = end(() => a)
  return [a, b]
}

/** Headers of a request that are the transport's, written by the door itself. */
const REQUEST_DROPPED = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'origin', 'referer', 'cookie'])

/** Headers of an answer that described the in-memory wire, not the answer. */
const RESPONSE_DROPPED = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length'])

/** An answer with no body may not be given one (fetch refuses a Response built so). */
const BODYLESS = new Set([101, 204, 205, 304])

const refusal = (status: number, error: string): Response =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

export interface OwnerDoor {
  /** One request of the owner's window, answered by the machine's own HTTP API. */
  readonly handle: (request: Request) => Promise<Response>
}

/**
 * The door over a server that holds the machine's request handler and never
 * listens. Each request rides its own in-memory line, so a stream left open
 * (the event feed) holds nothing another request waits on.
 */
export function createOwnerDoor(server: http.Server): OwnerDoor {
  const handle = async (request: Request): Promise<Response> => {
    const path = ownerDoorPathOf(request.url)
    if (path === null) return refusal(404, 'not_found')
    const method = request.method.toUpperCase()
    const body = method === 'GET' || method === 'HEAD' ? null : Buffer.from(await request.arrayBuffer())
    const headers: Record<string, string> = {}
    request.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (REQUEST_DROPPED.has(lower) || lower.startsWith('x-cookrew-') || lower.startsWith('sec-') || lower.startsWith('proxy-')) return
      headers[lower] = value
    })
    // A name this machine answers for (host-gate.ts · LOOPBACK_HOSTS): the request is its own.
    headers.host = '127.0.0.1'
    if (body !== null) headers['content-length'] = String(body.byteLength)

    const [near, far] = memoryLine()
    // To every check under the door the peer is this machine itself.
    Object.defineProperties(far, {
      remoteAddress: { value: '127.0.0.1' },
      remotePort: { value: 0 },
      localAddress: { value: '127.0.0.1' },
      localPort: { value: 0 }
    })
    ownerSockets.add(far)
    server.emit('connection', far)

    return new Promise<Response>((resolve) => {
      let settled = false
      const settle = (response: Response): void => {
        if (settled) return
        settled = true
        resolve(response)
      }
      const cut = (): void => {
        near.destroy()
        far.destroy()
      }
      // No agent: with one, Node dials a socket of its own and never asks for this line.
      const outgoing = http.request({ createConnection: () => near as unknown as net.Socket, method, path, headers })
      outgoing.on('error', () => {
        cut()
        settle(refusal(502, 'failed'))
      })
      request.signal?.addEventListener('abort', () => {
        outgoing.destroy()
        cut()
        settle(refusal(499, 'aborted'))
      }, { once: true })
      outgoing.on('response', (incoming) => {
        const answered = new Headers()
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (value === undefined || RESPONSE_DROPPED.has(key)) continue
          for (const one of Array.isArray(value) ? value : [value]) answered.append(key, one)
        }
        const status = incoming.statusCode ?? 502
        if (BODYLESS.has(status) || method === 'HEAD') {
          incoming.resume()
          incoming.on('end', cut)
          settle(new Response(null, { status, statusText: incoming.statusMessage, headers: answered }))
          return
        }
        // The answer's body as it arrives; letting go of it ends the request under it.
        incoming.on('close', cut)
        settle(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, statusText: incoming.statusMessage, headers: answered }))
      })
      outgoing.end(body ?? undefined)
    })
  }
  return { handle }
}
