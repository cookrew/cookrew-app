/**
 * THE MAC'S LOOPBACK, LIVE (owner 12-18, L281 「先A后C」: the coboard on the phone as live as
 * on the Mac). loopback-forward.ts answers a page's request in one piece, so a stream that
 * never ends (SSE) crossed the line one burst per answer, a couple of seconds behind. This
 * route carries the page's answer AS IT COMES:
 *
 *   POST /api/loopback/<port>/live   {method, path, headers, body?}   →   text/event-stream:
 *     event: head   data: {"status": 200, "headers": [[name, value], …]}
 *     data: <base64 of the next bytes of the page's answer>              (as many as come)
 *     event: end    data: {}                                             the answer is whole
 *     event: fail   data: {"error": "unreachable" | "timeout" | …, "status": 502}
 *
 * An event stream, because every line between here and the phone (the direct one, the sealed
 * one, the relay's door: relay-serving.ts) carries that type without holding it back; base64,
 * because the door carries it as text. The phone (native/phone_loopback.go) writes each piece
 * to the page as it comes, and its going away ends the request here.
 */

import http from 'node:http'
import { LOOPBACK_BODY_MAX, LOOPBACK_TIMEOUT_MS, answerHeaders, upstreamHeaders, type LoopbackRefusal, type LoopbackRequest } from './loopback-forward'

/** The most bytes of the page's answer one event carries (≈64 KB of base64). */
const LIVE_PIECE = 48 * 1024
/** A comment line this often, so no idle watch on the way takes a quiet page for a dead line. */
export const LIVE_PING_MS = 15_000

function frame(event: string | null, data: string): string {
  return `${event ? `event: ${event}\n` : ''}data: ${data}\n\n`
}

/** Carry the answer of this Mac's 127.0.0.1:<port> to `out` as it comes (the route's answer). */
export function pipeLoopbackLive(port: number, req: LoopbackRequest, out: http.ServerResponse, request: typeof http.request = http.request): void {
  out.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' })
  out.flushHeaders()
  let finished = false
  const ping = setInterval(() => out.write(': ping\n\n'), LIVE_PING_MS)
  const finish = (last: string): void => {
    if (finished) return
    finished = true
    clearInterval(ping)
    out.end(last)
  }
  const fail = (refusal: LoopbackRefusal): void => finish(frame('fail', JSON.stringify(refusal)))
  const body = req.body ? Buffer.from(req.body, 'base64') : null
  if (body && body.length > LOOPBACK_BODY_MAX) return fail({ error: 'too_large', status: 413 })

  let upstream: http.ClientRequest
  try {
    upstream = request({ host: '127.0.0.1', port, method: req.method, path: req.path, headers: upstreamHeaders(port, req.headers, body), timeout: LOOPBACK_TIMEOUT_MS }, onAnswer)
  } catch {
    // Node refused to build it (a header it cannot send): the page was never asked, and the ping stops.
    return fail({ error: 'bad_request', status: 400 })
  }
  function onAnswer(res: http.IncomingMessage): void {
    // The page answered: from here a quiet stream is the page's to keep, not a timeout.
    upstream.setTimeout(0)
    out.write(frame('head', JSON.stringify({ status: res.statusCode ?? 502, headers: answerHeaders(res.rawHeaders) })))
    res.on('data', (chunk: Buffer) => {
      let open = true
      for (let at = 0; at < chunk.length; at += LIVE_PIECE) open = out.write(frame(null, chunk.subarray(at, at + LIVE_PIECE).toString('base64'))) && open
      // The phone reads slower than the page writes: hold the page until the line drains.
      if (!open) {
        res.pause()
        out.once('drain', () => res.resume())
      }
    })
    res.on('end', () => finish(frame('end', '{}')))
    res.on('error', () => fail({ error: 'unreachable', status: 502 }))
  }
  upstream.on('timeout', () => {
    upstream.destroy()
    fail({ error: 'timeout', status: 504 })
  })
  upstream.on('error', () => fail({ error: 'unreachable', status: 502 }))
  // The phone went (its page closed, the line dropped): so does the request to the page.
  out.on('close', () => {
    clearInterval(ping)
    finished = true
    upstream.destroy()
  })
  upstream.end(body ?? undefined)
}
