import type { IncomingMessage } from 'node:http'
import type { ByteBudget } from './admission'

/**
 * A REQUEST BODY, whole, up to `max` bytes, its bytes held against the shared
 * budget as they arrive. Past either, the rest is read and dropped, so the
 * client is answered (413, or busy) rather than cut off mid-send; production
 * also caps the body at Caddy, and the server's requestTimeout bounds how long
 * anyone may keep sending. On success the caller holds `held` bytes of the
 * budget and gives them back when done; on failure nothing is held.
 */

export type BodyRead =
  | { readonly ok: true; readonly body: Buffer; readonly held: number }
  | { readonly ok: false; readonly reason: 'too_large' | 'busy' | 'aborted' }

export function readBody(req: IncomingMessage, max: number, budget: ByteBudget): Promise<BodyRead> {
  return new Promise((resolve) => {
    // One list, added to: a copy of it for every piece costs the square of the pieces.
    const chunks: Buffer[] = []
    let size = 0
    let held = 0
    let failed: 'too_large' | 'busy' | null = Number(req.headers['content-length'] ?? '0') > max ? 'too_large' : null
    const drop = (reason: 'too_large' | 'busy'): void => {
      failed = reason
      chunks.length = 0
      budget.give(held)
      held = 0
    }
    const done = (read: BodyRead): void => {
      if (!read.ok) budget.give(held)
      resolve(read)
    }
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (failed !== null) return
      if (size > max) return drop('too_large')
      if (!budget.take(chunk.length)) return drop('busy')
      held += chunk.length
      chunks.push(chunk)
    })
    req.on('end', () => done(failed !== null ? { ok: false, reason: failed } : { ok: true, body: Buffer.concat(chunks), held }))
    req.on('error', () => done({ ok: false, reason: 'aborted' }))
    req.on('aborted', () => done({ ok: false, reason: 'aborted' }))
  })
}
