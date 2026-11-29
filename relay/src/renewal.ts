import type { IncomingMessage } from 'node:http'
import { RENEWAL_BODY_DEADLINE_MS, RENEWAL_BODY_MAX } from './canvas-policy'

/**
 * THE BODY OF A LINE'S RENEWAL (canvas.ts · renewal): `{ "pass": "<line pass>" }`
 * and nothing else is read from it. Bounded in size and in time, because the
 * relay serves no request deadline (a line is held for hours) and a body that
 * never ends would otherwise hold its socket for ever. The pass is handed on
 * and never written anywhere.
 */

export type RenewalBody =
  | { readonly ok: true; readonly pass: string }
  | { readonly ok: false; readonly status: 400 | 408 | 413 }

/** `{ pass }` from the text, or null when it is not that. */
export const passOf = (text: string): string | null => {
  try {
    const body: unknown = JSON.parse(text)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
    const { pass } = body as Record<string, unknown>
    return typeof pass === 'string' ? pass : null
  } catch {
    return null
  }
}

/** Read the body, once, and say what it was. A body too large is drained, not kept. */
export function readRenewal(
  request: IncomingMessage,
  done: (body: RenewalBody) => void,
  limits: { readonly maxBytes?: number; readonly deadlineMs?: number } = {}
): void {
  const maxBytes = limits.maxBytes ?? RENEWAL_BODY_MAX
  const chunks: Buffer[] = []
  let size = 0
  let settled = false
  const settle = (body: RenewalBody): void => {
    if (settled) return
    settled = true
    clearTimeout(deadline)
    done(body)
  }
  const deadline = setTimeout(() => settle({ ok: false, status: 408 }), limits.deadlineMs ?? RENEWAL_BODY_DEADLINE_MS)
  deadline.unref?.()
  request.on('data', (chunk: Buffer) => {
    size += chunk.byteLength
    if (size <= maxBytes) chunks.push(chunk)
  })
  request.on('end', () => {
    if (size > maxBytes) {
      settle({ ok: false, status: 413 })
      return
    }
    const pass = passOf(Buffer.concat(chunks).toString('utf8'))
    settle(pass === null ? { ok: false, status: 400 } : { ok: true, pass })
  })
  request.on('error', () => settle({ ok: false, status: 400 }))
}
