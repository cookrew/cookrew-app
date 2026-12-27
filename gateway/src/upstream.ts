import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http'
import https from 'node:https'
import { redact } from './log'
import type { Tokens } from './prices'
import { createUsageMeter } from './usage'
import { forwardedBetas } from './validate'

/**
 * ONE REQUEST UPSTREAM, with the user's own sub-key, its answer streamed back
 * as it comes (SSE included: nothing is buffered on a 2xx; the usage in it is
 * read as it passes, usage.ts). node's own http/https rather than fetch, so
 * no client timeout but ours applies: the request is ended after `idleMs`
 * with no byte either way and after `totalMs` in all.
 *
 * WHAT CROSSES. Out: the body, content-type, accept, anthropic-version, the
 * known anthropic-beta values, and the sub-key (Bearer on /v1, x-api-key on
 * /anthropic). Nothing else of the client's. Back: the status and an
 * allowlist of headers, less any the Connection header names, with anything
 * shaped like a key scrubbed out of them. An error answer is read whole first
 * (64 KiB at most) so the sub-key's spent credit can be told from any other
 * refusal, and is scrubbed the same way before it is passed on.
 *
 * WHAT IT COST. A 2xx says so in its usage, or (none found) cost its
 * reservation; an error answer cost nothing (the model did not run); a
 * request that never connected cost nothing; one lost after it was sent may
 * have been charged, so it costs its reservation.
 */

export type Charge = { readonly kind: 'usage'; readonly tokens: Tokens } | { readonly kind: 'none' } | { readonly kind: 'reservation' }

export type Forwarded =
  | { readonly kind: 'answered'; readonly status: number; readonly charge: Charge }
  | { readonly kind: 'quota' }
  | { readonly kind: 'paused' }
  | { readonly kind: 'bad_key' }
  | { readonly kind: 'unavailable'; readonly charge: Charge }

export interface ForwardRequest {
  readonly surface: 'openai' | 'anthropic'
  /** The upstream path with the query to forward (validate.ts · forwardedQuery). */
  readonly path: string
  readonly body: Buffer
  readonly clientHeaders: IncomingHttpHeaders
  readonly apiKey: string
}

export interface Upstream {
  forward(input: ForwardRequest, res: ServerResponse): Promise<Forwarded>
}

export interface UpstreamOptions {
  readonly base: string
  readonly idleMs: number
  readonly totalMs: number
}

const REQUEST_HEADERS = ['content-type', 'accept', 'anthropic-version'] as const
const RESPONSE_HEADERS = ['content-type', 'cache-control', 'retry-after', 'x-request-id', 'request-id'] as const
const ERROR_BODY_MAX = 64 * 1024
const QUOTA = /out of credit|credit limit|period limit|quota/i
const PAUSED = /api ?key is not enabled|api ?key (?:is )?disabled/i
/** Errors that mean the request never reached the upstream. */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

const requestHeaders = (input: ForwardRequest): OutgoingHttpHeaders => {
  const betas = input.surface === 'anthropic' ? forwardedBetas(input.clientHeaders['anthropic-beta']) : null
  return {
    ...Object.fromEntries(REQUEST_HEADERS.flatMap((name) => (typeof input.clientHeaders[name] === 'string' ? [[name, input.clientHeaders[name]]] : []))),
    ...(betas === null ? {} : { 'anthropic-beta': betas }),
    'content-length': String(input.body.length),
    'accept-encoding': 'identity',
    'user-agent': 'cookrew-gateway',
    ...(input.surface === 'anthropic' ? { 'x-api-key': input.apiKey } : { authorization: `Bearer ${input.apiKey}` })
  }
}

/** Every key taken out: the sub-key itself and anything shaped like one. */
const scrubbed = (text: string, apiKey: string): string => redact(text.split(apiKey).join('[redacted]'))

const responseHeaders = (headers: IncomingHttpHeaders, apiKey: string, length: string | null): OutgoingHttpHeaders => {
  const named = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== '')
  )
  const picked = RESPONSE_HEADERS.filter((name) => !named.has(name) && typeof headers[name] === 'string').map((name) => [name, scrubbed(String(headers[name]), apiKey)])
  const sse = String(headers['content-type'] ?? '').startsWith('text/event-stream') ? [['x-accel-buffering', 'no']] : []
  return Object.fromEntries([...picked, ...(length === null ? [] : [['content-length', length]]), ...sse])
}

const classify = (status: number, text: string): 'quota' | 'paused' | 'bad_key' | null => {
  if (QUOTA.test(text)) return 'quota'
  if (PAUSED.test(text)) return 'paused'
  if (status === 401) return 'bad_key'
  return null
}

export function createUpstream(options: UpstreamOptions): Upstream {
  const base = new URL(options.base)
  const client = base.protocol === 'https:' ? https : http
  const agent = new client.Agent({ keepAlive: true, maxSockets: 256 })

  const forward = (input: ForwardRequest, res: ServerResponse): Promise<Forwarded> =>
    new Promise((resolve) => {
      let settled = false
      const done = (outcome: Forwarded): void => {
        if (settled) return
        settled = true
        clearTimeout(total)
        resolve(outcome)
      }
      // The client left while its call waited (for its key, the first time): its answer's 'close' has been and
      // gone, and that is what settles a call below. Nothing is asked upstream for nobody.
      if (res.destroyed) {
        resolve({ kind: 'unavailable', charge: { kind: 'none' } })
        return
      }
      const request = client.request(new URL(input.path, base), { method: 'POST', headers: requestHeaders(input), agent }, (answer) => {
        const status = answer.statusCode ?? 502
        if (status >= 200 && status < 300) stream(answer, status)
        else readError(answer, status)
      })
      const total = setTimeout(() => request.destroy(new Error('the upstream took too long')), options.totalMs)

      const stream = (answer: IncomingMessage, status: number): void => {
        // Gone by now, however it went: there is no 'close' left to wait for.
        if (res.destroyed) {
          request.destroy()
          return done({ kind: 'answered', status, charge: { kind: 'reservation' } })
        }
        const meter = createUsageMeter(String(answer.headers['content-type'] ?? ''))
        const length = typeof answer.headers['content-length'] === 'string' ? answer.headers['content-length'] : null
        res.writeHead(status, responseHeaders(answer.headers, input.apiKey, length))
        res.flushHeaders()
        res.socket?.setNoDelay(true)
        answer.on('data', (chunk: Buffer) => meter.write(chunk))
        // Cut off mid-stream: the client must see the stream break, not a clean end that loses the rest.
        answer.on('error', () => res.destroy())
        answer.on('close', () => {
          if (!answer.complete) res.destroy()
        })
        res.on('close', () => {
          const tokens = meter.tokens()
          done({ kind: 'answered', status, charge: tokens === null ? { kind: 'reservation' } : { kind: 'usage', tokens } })
        })
        answer.pipe(res)
      }

      const readError = (answer: IncomingMessage, status: number): void => {
        let chunks: readonly Buffer[] = []
        let size = 0
        answer.on('data', (chunk: Buffer) => {
          if (size < ERROR_BODY_MAX) chunks = [...chunks, chunk]
          size += chunk.length
        })
        answer.on('error', () => done({ kind: 'unavailable', charge: { kind: 'none' } }))
        answer.on('end', () => {
          const text = Buffer.concat(chunks).subarray(0, ERROR_BODY_MAX).toString('utf8')
          const kind = classify(status, text)
          if (kind !== null) return done({ kind })
          if (res.destroyed) return done({ kind: 'answered', status, charge: { kind: 'none' } })
          const body = scrubbed(text, input.apiKey)
          res.writeHead(status, responseHeaders(answer.headers, input.apiKey, String(Buffer.byteLength(body))))
          res.end(body)
          done({ kind: 'answered', status, charge: { kind: 'none' } })
        })
      }

      request.setTimeout(options.idleMs, () => request.destroy(new Error('the upstream went quiet')))
      request.on('error', (error: NodeJS.ErrnoException) => {
        if (res.headersSent) {
          res.destroy()
          return
        }
        done({ kind: 'unavailable', charge: NEVER_SENT.has(error.code ?? '') ? { kind: 'none' } : { kind: 'reservation' } })
      })
      // The client went away before its answer was whole: stop spending on it.
      res.on('close', () => {
        if (!res.writableFinished) request.destroy()
      })
      request.end(input.body)
    })

  return { forward }
}
