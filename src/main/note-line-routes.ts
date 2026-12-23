import type http from 'node:http'
import { respondJson } from './mobile-http'
import type { NoteLine } from './note-line'

/**
 * GET /api/notes/stream, the phone app's line of notifications (note-line.ts). Its owner's devices
 * alone: it carries words.
 *
 *   event: standing  {"boot": "…", "notes": [LineNote…]}   first, and once
 *   event: note      LineNote
 *   event: clear     {"tag": "agent:…"}
 *   event: beat      1                                       every BEAT_MS
 *
 * The beat is slow on purpose: each one wakes a sleeping phone's radio. The relay drops a stream
 * silent for 120 s, so two fit in that; and it stands in for the sealed session's own ping, which a
 * quiet session sends only after 45 s of nothing (seal2/spec.ts · QUIET_PING_MS).
 */
export const NOTES_PATH = '/api/notes/stream'
export const BEAT_MS = 40_000

export function handleNoteLine(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  deps: { line: NoteLine | undefined; owner: boolean; beatMs?: number }
): void {
  if (!deps.owner) return respondJson(response, 403, { error: 'owner-only' })
  const line = deps.line
  if (!line) return respondJson(response, 404, { error: 'no notes here' })
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' })
  const send = (event: string, data: unknown): void => {
    if (!response.writableEnded && !response.destroyed) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  send('standing', { boot: line.boot, notes: line.standing() })
  const off = line.on((event) => (event.kind === 'note' ? send('note', event.note) : send('clear', { tag: event.tag })))
  const beat = setInterval(() => send('beat', 1), deps.beatMs ?? BEAT_MS)
  beat.unref?.()
  const end = (): void => {
    clearInterval(beat)
    off()
  }
  request.on('close', end)
  response.on('close', end)
}
