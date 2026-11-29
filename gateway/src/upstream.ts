import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http'
import https from 'node:https'
import { redact } from './log'

/**
 * ONE REQUEST UPSTREAM, with the user's own sub-key, its answer streamed back
 * as it comes (SSE included: nothing is buffered on a 2xx). node's own
 * http/https rather than fetch, so no client timeout but ours applies: the
 * request is ended after `idleMs` with no byte either way (before the answer
 * starts and between its chunks) and after `totalMs` in all.
 *
 * WHAT CROSSES. Out: the body, the content and protocol headers a client sets
 * (content-type, accept, anthropic-version, anthropic-beta, openai-beta), and
 * the sub-key (Bearer on /v1, x-api-key on /anthropic). Never the client's
 * pass, cookies or anything else. Back: the status and a short list of
 * headers (content-type, cache-control, retry-after, request ids). An error
 * answer is read whole first (64 KiB at most) so the gateway can tell the
 * sub-key's spent credit from any other refusal, and has any key in it
 * redacted before it is passed on.
 */

export type Forwarded =
  | { readonly kind: 'answered'; readonly status: number }
  | { readonly kind: 'quota' }
  | { readonly kind: 'paused' }
  | { readonly kind: 'bad_key' }
  | { readonly kind: 'unavailable' }

export interface ForwardRequest {
  readonly surface: 'openai' | 'anthropic'
  /** The upstream path with the client's query. */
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

const REQUEST_HEADERS = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta', 'openai-beta'] as const
const RESPONSE_HEADERS = ['content-type', 'content-encoding', 'cache-control', 'retry-after', 'x-request-id', 'request-id'] as const
const ERROR_BODY_MAX = 64 * 1024
const QUOTA = /out of credit|credit limit|period limit|quota/i
const PAUSED = /api ?key is not enabled|api ?key (?:is )?disabled/i

const requestHeaders = (input: ForwardRequest): OutgoingHttpHeaders => ({
  ...Object.fromEntries(REQUEST_HEADERS.flatMap((name) => (typeof input.clientHeaders[name] === 'string' ? [[name, input.clientHeaders[name]]] : []))),
  'content-length': String(input.body.length),
  'accept-encoding': 'identity',
  'user-agent': 'cookrew-gateway',
  ...(input.surface === 'anthropic' ? { 'x-api-key': input.apiKey } : { authorization: `Bearer ${input.apiKey}` })
})

const responseHeaders = (headers: IncomingHttpHeaders, withLength: boolean): OutgoingHttpHeaders => {
  const picked = RESPONSE_HEADERS.flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]]))
  const length = withLength && headers['content-length'] !== undefined ? [['content-length', headers['content-length']]] : []
  const sse = String(headers['content-type'] ?? '').startsWith('text/event-stream') ? [['x-accel-buffering', 'no']] : []
  return Object.fromEntries([...picked, ...length, ...sse])
}

/** An upstream error body, every key in it taken out: the sub-key itself and anything shaped like one. */
const scrubbed = (text: string, apiKey: string): string => redact(text.split(apiKey).join('[redacted]'))

const classify = (status: number, text: string): Forwarded['kind'] | null => {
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
      const url = new URL(input.path, base)
      const request = client.request(url, { method: 'POST', headers: requestHeaders(input), agent }, (answer) => {
        const status = answer.statusCode ?? 502
        if (status >= 200 && status < 300) stream(answer, status)
        else readError(answer, status)
      })
      const total = setTimeout(() => request.destroy(new Error('the upstream took too long')), options.totalMs)

      const stream = (answer: IncomingMessage, status: number): void => {
        res.writeHead(status, responseHeaders(answer.headers, true))
        res.flushHeaders()
        res.socket?.setNoDelay(true)
        // Cut off mid-stream: the client must see the stream break, not a clean end that loses the rest.
        answer.on('error', () => res.destroy())
        answer.on('close', () => {
          if (!answer.complete) res.destroy()
        })
        res.on('close', () => done({ kind: 'answered', status }))
        answer.pipe(res)
      }

      const readError = (answer: IncomingMessage, status: number): void => {
        let chunks: readonly Buffer[] = []
        let size = 0
        answer.on('data', (chunk: Buffer) => {
          if (size < ERROR_BODY_MAX) chunks = [...chunks, chunk]
          size += chunk.length
        })
        answer.on('error', () => done({ kind: 'unavailable' }))
        answer.on('end', () => {
          const text = Buffer.concat(chunks).subarray(0, ERROR_BODY_MAX).toString('utf8')
          const kind = classify(status, text)
          if (kind !== null) return done({ kind } as Forwarded)
          if (res.destroyed) return done({ kind: 'answered', status })
          const body = scrubbed(text, input.apiKey)
          res.writeHead(status, { ...responseHeaders(answer.headers, false), 'content-length': String(Buffer.byteLength(body)) })
          res.end(body)
          done({ kind: 'answered', status })
        })
      }

      request.setTimeout(options.idleMs, () => request.destroy(new Error('the upstream went quiet')))
      request.on('error', () => {
        if (res.headersSent) {
          res.destroy()
          done({ kind: 'answered', status: res.statusCode })
        } else done({ kind: 'unavailable' })
      })
      // The client went away before its answer was whole: stop spending on it.
      res.on('close', () => {
        if (!res.writableFinished) request.destroy()
      })
      request.end(input.body)
    })

  return { forward }
}
