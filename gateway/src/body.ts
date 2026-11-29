import type { IncomingMessage } from 'node:http'

/**
 * A REQUEST BODY, whole, up to `max` bytes. Past that the rest is read and
 * dropped, so the client is answered 413 rather than cut off mid-send
 * (production also caps it at Caddy, and the server's requestTimeout bounds
 * how long anyone may keep sending).
 */

export type BodyRead = { readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly reason: 'too_large' | 'aborted' }

export function readBody(req: IncomingMessage, max: number): Promise<BodyRead> {
  return new Promise((resolve) => {
    let chunks: readonly Buffer[] = []
    let size = 0
    let over = Number(req.headers['content-length'] ?? '0') > max
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) over = true
      if (!over) chunks = [...chunks, chunk]
    })
    req.on('end', () => resolve(over ? { ok: false, reason: 'too_large' } : { ok: true, body: Buffer.concat(chunks) }))
    req.on('error', () => resolve({ ok: false, reason: 'aborted' }))
    req.on('aborted', () => resolve({ ok: false, reason: 'aborted' }))
  })
}
