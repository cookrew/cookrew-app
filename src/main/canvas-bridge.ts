import { RELAY_LINE_MARKER } from './seal-proof'
import { SEALED_MARKER } from '../shared/remote-unlock'
import http from 'node:http'
import { decodeFrame, encodeFrame, type RelayFrame } from '../shared/relay-frame'
import { bodiless } from './http-compress'

/**
 * FRAMES BACK INTO REQUESTS — the desktop end of the canvas relay.
 *
 * canvas-link owns the two long streams; this owns what rides them. Each
 * `open` becomes a real HTTP request against the companion's OWN listener on
 * loopback, and its answer goes back as head/chunk/end. Nothing here decides
 * who may ask: the request lands on the same handler that answers on the LAN,
 * so the pairing gate, the admission ceremony and the workspace scope are
 * unchanged and unaware. THE RELAY ADDS NO AUTHORITY — it carries the asking.
 *
 * WHY 127.0.0.1:8639 AND NOT THE TLS PORT. The companion serves the whole app
 * on both, and the plaintext listener is the one that needs no certificate
 * dance from a client that is this process. Loopback plaintext is the same
 * trust boundary the desktop's own renderer already uses; what leaves the
 * machine is the relay's TLS, and (when the seal lands) the seal under it.
 *
 * WHY THE MARKER HEADER. A relayed request reaches the server from loopback,
 * and loopback is trusted in ways a phone is not (console-pointer.ts,
 * relay-device.ts). `x-cookrew-relay: 1` says "this peer is not really
 * local", and it is set HERE rather than inferred there because only this
 * file knows it.
 *
 * NO REQUEST IS SPECIAL, INCLUDING THE FIRST. A phone is authorised at this
 * Mac by the pairing token, on the relay exactly as on the LAN, so there is
 * one gate rather than two that drift apart. The registry names the caller in
 * `x-cookrew-device` on the way through; the marker written below is half of
 * what makes that name believable, and relay-device.ts is the other half.
 *
 * WHAT IT REFUSES: more than `maxOpen` exchanges at once, a request body over
 * its ceiling (the registry's own, unless the line is not the relay's), and
 * nothing else. Both refusals are `abort`
 * frames rather than dropped lines — a caller must learn its exchange is over.
 */

/** The companion's plaintext listener. Loopback, asserted rather than assumed. */
export const BRIDGE_HOST = '127.0.0.1'

/** Set by the bridge so the served renderer is the BUILT bundle, not Vite's graph. */
export const RELAY_MARKER = 'x-cookrew-relay'

/**
 * How much RAW body travels in one `chunk`.
 *
 * A frame is capped at a megabyte by the wire and base64 costs a third, so
 * 384 KB of bytes encodes to 512 KB of frame with room to spare. The registry
 * uses the same number coming the other way; they are the same constant for
 * the same reason and not by coincidence.
 */
export const BRIDGE_CHUNK = 384 * 1024

/** The registry will not send more than this, and neither will this accept it (unless told otherwise: `bodyMaxFor`). */
export const BRIDGE_BODY_MAX = 4 * 1024 * 1024

/** Exchanges in flight at once. Beyond it, `abort{reason:'busy'}`. */
export const BRIDGE_MAX_OPEN = 64

/** One local answer, reduced to what the bridge moves. */
export interface BridgeResponse {
  readonly status: number
  readonly headers: Record<string, string>
  onData(listener: (chunk: Buffer) => void): void
  onEnd(listener: () => void): void
  /** Hold the answer back while whoever reads it catches up. */
  pause?(): void
  resume?(): void
}

/** One local request in flight. */
export interface BridgeCall {
  write(body: Buffer): void
  end(): void
  destroy(): void
}

/**
 * How the bridge reaches the companion. Injectable so a test can point it at
 * a server it stood up itself — the default is exactly that, aimed at 8639.
 */
export type BridgeDialer = (
  input: { readonly method: string; readonly path: string; readonly headers: Record<string, string> },
  onResponse: (response: BridgeResponse) => void,
  onError: (error: Error) => void
) => BridgeCall

export interface CanvasBridge {
  /** One line off the downlink. Anything that is not an exchange is ignored. */
  readonly frame: (line: string) => void
  /** The line went away: every local request riding it is over. */
  readonly reset: () => void
  /** Exchanges in flight, for the health line and the tests. */
  readonly open: () => number
}

export interface CanvasBridgeDeps {
  /** Frames going up. canvas-link's `send`; the frame itself, for a sender that sorts them. */
  readonly send: (line: string, frame: RelayFrame) => void
  readonly dial?: BridgeDialer
  readonly maxOpen?: number
  /**
   * The largest body one request may have, in raw bytes, by its method and
   * path. Absent, BRIDGE_BODY_MAX for every request: the relay's line carries
   * no more (the registry refuses it first). The direct link has no registry
   * in the way and takes a whole attachment, on the attachment route only.
   */
  readonly bodyMaxFor?: (method: string, path: string) => number
  /**
   * Raw bytes of request bodies held at once, across every exchange still
   * arriving. Past it, `abort{reason:'busy'}`. Absent, no budget beyond
   * `maxOpen` × the largest body.
   */
  readonly bodyBudget?: number
  readonly log?: (message: string) => void
  /**
   * Raw bytes per `chunk` frame. The relay's line takes 384 KB; a WebRTC data
   * channel to Safari does not take a message that large, so the direct link
   * (rtc-peer.ts) asks for less.
   */
  readonly chunk?: number
  /**
   * May this exchange's answer keep being read? False means its frames are
   * piling up faster than the line takes them: the local answer is paused,
   * and `resume` runs when there is room again (relay-uplink.ts), or `giveUp`
   * when there never was: the exchange is aborted. Absent, an answer is read
   * as fast as loopback gives it.
   */
  readonly room?: (id: string, resume: () => void, giveUp: () => void) => boolean
}

/**
 * Several `Set-Cookie` travel as ONE header value with newlines between them,
 * because a frame's headers are a map and HTTP's are not. The registry splits
 * on exactly that and re-pins each cookie to the relay path.
 */
export const flattenHeaders = (headers: http.IncomingHttpHeaders): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) out[key] = value.join(key.toLowerCase() === 'set-cookie' ? '\n' : ', ')
    else out[key] = String(value)
  }
  return out
}

/** The default: the companion's own plaintext listener, on loopback. */
/**
 * A path as the log may show it: never the query. Event streams carry the
 * pairing token as `?token=` (EventSource cannot set a header), and a log line
 * is a file anyone with the disk can read.
 */
export const loggedPath = (path: string): string => {
  const cut = path.indexOf('?')
  return cut === -1 ? path : `${path.slice(0, cut)}?…`
}

/** What says where a request ends or what the socket becomes: only this file may say that. */
const FRAMING_HEADERS = new Set(['host', RELAY_MARKER, SEALED_MARKER, RELAY_LINE_MARKER, 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect'])

const withoutFraming = (headers: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !FRAMING_HEADERS.has(name.toLowerCase())))

/**
 * A BODY NEVER OUTLIVES ITS REQUEST. Node sends no framing for GET, DELETE, OPTIONS
 * or HEAD by default, and a caller can name any length, so without this the bytes
 * of a body reach the keep-alive socket raw and the server reads them as a second
 * request: one with no marker, on loopback, which this Mac takes for itself. So no
 * length from outside is believed, and any body at all goes chunked.
 */
export const loopbackDialer =
  (port: number, host: string = BRIDGE_HOST, marks: Readonly<Record<string, string>> = {}): BridgeDialer =>
  (input, onResponse, onError) => {
    const request = http.request(
      {
        host,
        port,
        method: input.method,
        path: input.path,
        headers: {
          ...withoutFraming(input.headers),
          // The server builds its URL from this, so it must be present and
          // parseable — and it must be OURS, never whatever a caller sent.
          host: `${host}:${port}`,
          [RELAY_MARKER]: '1',
          ...marks
        }
      },
      (response) => {
        // A paused stream: nothing is read until the consumer subscribes,
        // which it does synchronously inside this call.
        response.on('error', onError)
        onResponse({
          status: response.statusCode ?? 502,
          headers: flattenHeaders(response.headers),
          onData: (listener) => void response.on('data', (chunk: Buffer) => listener(chunk)),
          onEnd: (listener) => void response.on('end', listener),
          pause: () => void response.pause(),
          resume: () => void response.resume()
        })
      }
    )
    request.on('error', onError)
    return {
      write: (body) => {
        if (!request.headersSent) request.setHeader('transfer-encoding', 'chunked')
        request.write(body)
      },
      end: () => request.end(),
      destroy: () => request.destroy()
    }
  }

/** A body as it arrives, newest first. Immutable, and O(1) to add to. */
type BodyPieces = { readonly last: Buffer; readonly before: BodyPieces } | null

/** The pieces in the order they arrived. */
const inOrder = (pieces: BodyPieces): Buffer[] => {
  const out: Buffer[] = []
  for (let at = pieces; at !== null; at = at.before) out.push(at.last)
  return out.reverse()
}

/** Every exchange this desktop is answering right now. */
interface Exchange {
  readonly method: string
  readonly path: string
  readonly headers: Record<string, string>
  /** The reserved seal, carried and never read. Absent when nobody sealed. */
  readonly sealed?: string
  /** The body so far, newest piece first: adding one costs the same at the 6,400th piece as at the first. */
  readonly body: BodyPieces
  readonly bytes: number
  /** The largest body this one may have (`bodyMaxFor`). */
  readonly max: number
}

/** A call that was never made: what is written to it goes nowhere. */
const NO_CALL: BridgeCall = { write: () => undefined, end: () => undefined, destroy: () => undefined }

/**
 * A DIALER THAT NEVER THROWS. Node refuses to build some requests outright, as `http.request` is called: a
 * path with a space in it, a method that is no token, a header value past latin1. The frame that asks for
 * one is read inside the registry line's listener, where a throw is caught by nobody and ends the daemon
 * (the two sealed paths guard the same call: canvas-seal-terminus.ts · start, seal2-serve-http.ts). Here it
 * is the call failing, said the way every other failure of it is said: through `onError`, once the caller
 * has its call on the books.
 */
const neverThrows =
  (dial: BridgeDialer): BridgeDialer =>
  (input, onResponse, onError) => {
    try {
      return dial(input, onResponse, onError)
    } catch (error) {
      queueMicrotask(() => onError(error instanceof Error ? error : new Error(String(error))))
      return NO_CALL
    }
  }

export const createCanvasBridge = (deps: CanvasBridgeDeps): CanvasBridge => {
  const dial = neverThrows(deps.dial ?? loopbackDialer(8639))
  const maxOpen = deps.maxOpen ?? BRIDGE_MAX_OPEN
  const bodyMaxFor = deps.bodyMaxFor ?? ((): number => BRIDGE_BODY_MAX)
  const bodyBudget = deps.bodyBudget ?? Number.POSITIVE_INFINITY
  const chunkBytes = deps.chunk ?? BRIDGE_CHUNK
  const log = deps.log ?? ((): void => undefined)

  /** Requests whose body is still arriving. */
  const arriving = new Map<string, Exchange>()
  /** Raw body bytes held across every exchange still arriving. */
  const holding = (): number => {
    let total = 0
    for (const held of arriving.values()) total += held.bytes
    return total
  }
  /** Local calls in flight, so the caller hanging up stops the desktop working. */
  const calls = new Map<string, BridgeCall>()

  const send = (frame: RelayFrame): void => deps.send(encodeFrame(frame), frame)

  const abort = (id: string, reason: string): void => {
    arriving.delete(id)
    calls.get(id)?.destroy()
    calls.delete(id)
    send({ t: 'abort', id, reason })
  }

  /**
   * The answer, streamed. The head goes out the moment it arrives and every
   * burst is written as it lands — buffering here would turn the companion's
   * event stream into a transcript, which is the one thing this must not do.
   */
  const answer = (id: string, exchange: Exchange): void => {
    const seal = exchange.sealed === undefined ? {} : { sealed: exchange.sealed }
    let ended = false
    /** Set when the answer is over on its head and its local call must be let go. */
    let discard = false
    let call: BridgeCall | null = null
    const end = (): void => {
      if (ended) return
      ended = true
      calls.delete(id)
      send({ t: 'end', id })
    }
    const dialed = dial(
      { method: exchange.method, path: exchange.path, headers: exchange.headers },
      (response) => {
        send({ t: 'head', id, status: response.status, headers: response.headers, ...seal })
        // A 1xx, 204 or 304 IS its head. The exchange ends here rather than on
        // the socket's `end`, because whether that ever fires depends on which
        // Node is reading and on what the answer said about a body it does not
        // have — measured 2026-09-08 as every beacon holding a relay exchange
        // for 120 s until sixteen of them shut the door (`too_many_exchanges`).
        if (bodiless(response.status)) {
          end()
          // And the LOCAL call is over too. A response nobody reads never
          // emits `end`, so the http client never hands its socket back and
          // the server never arms its keep-alive clock: measured 2026-11-01 as
          // 124 loopback sockets on each side, one pair per relayed beacon,
          // for the life of the app. Destroyed rather than drained: draining
          // waits on an `end` the 09-08 204 never sent. The cost is a body
          // still unsent when the head lands, which no route has today (a
          // beacon is one small write). A dialer that answered synchronously
          // has no call yet; it is let go below, once its body is written.
          discard = true
          call?.destroy()
          return
        }
        response.onData((chunk) => {
          // ≤ 384 KB of RAW bytes per frame: a single read off a fast local
          // socket can be larger, and one oversized frame is refused by the
          // decoder at the other end rather than truncated.
          for (let at = 0; at < chunk.byteLength; at += chunkBytes) {
            send({
              t: 'chunk',
              id,
              data: chunk.subarray(at, at + chunkBytes).toString('base64'),
              ...seal
            })
          }
          if (
            deps.room &&
            response.pause &&
            !deps.room(
              id,
              () => response.resume?.(),
              () => {
                log(`canvas bridge: ${exchange.method} ${loggedPath(exchange.path)} gave up, the line could not carry it`)
                ended = true
                abort(id, 'line-too-slow')
              }
            )
          )
            response.pause()
        })
        response.onEnd(end)
      },
      (error) => {
        // An exchange that already ended has nothing left to abort: the socket
        // behind a bodiless answer may still report its own late trouble.
        if (ended) return
        // The companion failing is OURS, and it must not take the line with
        // it: one bad request would otherwise drop every other exchange.
        log(`canvas bridge: ${exchange.method} ${loggedPath(exchange.path)} failed: ${error.message}`)
        abort(id, 'companion-failed')
      }
    )
    // A dialer that answers synchronously has ended before the call is on the
    // books; a call that is over is not in flight.
    call = dialed
    if (!ended) calls.set(id, dialed)
    // Piece by piece: a 100 MB attachment joined first would be held twice.
    if (exchange.bytes > 0) for (const piece of inOrder(exchange.body)) dialed.write(piece)
    dialed.end()
    if (discard) dialed.destroy()
  }

  return {
    open: () => arriving.size + calls.size,

    reset: () => {
      for (const call of calls.values()) call.destroy()
      calls.clear()
      arriving.clear()
    },

    frame: (line) => {
      const frame = decodeFrame(line)
      // An unparseable message is not a frame and gets no answer: replying to
      // one would tell whoever sent it that something is listening.
      if (!frame) return
      switch (frame.t) {
        case 'open': {
          if (arriving.size + calls.size >= maxOpen) {
            log(`canvas bridge: refused ${loggedPath(frame.path)}, ${maxOpen} exchanges already open`)
            send({ t: 'abort', id: frame.id, reason: 'busy' })
            return
          }
          arriving.set(frame.id, {
            method: frame.method,
            path: frame.path,
            headers: frame.headers,
            ...(frame.sealed === undefined ? {} : { sealed: frame.sealed }),
            body: null,
            bytes: 0,
            max: bodyMaxFor(frame.method, frame.path)
          })
          return
        }
        case 'body': {
          const held = arriving.get(frame.id)
          // A body for an exchange that is not open — a late frame after an
          // abort — is not an error worth answering.
          if (!held) return
          const bytes = Buffer.from(frame.data, 'base64')
          const size = held.bytes + bytes.byteLength
          if (size > held.max) {
            abort(frame.id, 'body-too-large')
            return
          }
          if (holding() + bytes.byteLength > bodyBudget) {
            log(`canvas bridge: refused ${loggedPath(held.path)}, ${bodyBudget} bytes of bodies already held`)
            abort(frame.id, 'busy')
            return
          }
          const next: Exchange = { ...held, body: { last: bytes, before: held.body }, bytes: size }
          if (frame.done !== true) {
            arriving.set(frame.id, next)
            return
          }
          arriving.delete(frame.id)
          answer(frame.id, next)
          return
        }
        case 'end':
        case 'abort': {
          // THE CALLER HUNG UP — a closed tab, a lost network, a phone that
          // walked out of range. Stopping the local request is what ends an
          // event stream rather than leaking it for the life of the app.
          arriving.delete(frame.id)
          calls.get(frame.id)?.destroy()
          calls.delete(frame.id)
          return
        }
        default:
          return
      }
    }
  }
}
