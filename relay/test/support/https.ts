import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { TLSSocket } from 'node:tls'

/**
 * A CLIENT THAT TRUSTS ONE TEST ROOT, over node's own https: an answer read to
 * the end, and a held stream for a line's two halves.
 */

export interface Answer {
  readonly status: number
  readonly headers: IncomingMessage['headers']
  readonly body: string
  /** The serial of the certificate the server presented, upper-case hex. */
  readonly serial: string | null
}

export interface Ask {
  readonly method?: string
  readonly headers?: Record<string, string>
  readonly body?: string
  readonly ca?: string
}

/** One request to 127.0.0.1:<port>, as `localhost` for TLS, read whole. */
export function ask(scheme: 'http' | 'https', port: number, route: string, options: Ask = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const common = { host: '127.0.0.1', port, path: route, method: options.method ?? 'GET', headers: options.headers ?? {}, agent: false as const }
    const onAnswer = (response: IncomingMessage): void => {
      const chunks: Buffer[] = []
      const socket = response.socket as TLSSocket
      const serial = typeof socket.getPeerCertificate === 'function' ? socket.getPeerCertificate().serialNumber ?? null : null
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8'), serial }))
      response.on('error', reject)
    }
    const sent: ClientRequest =
      scheme === 'https'
        ? httpsRequest({ ...common, servername: 'localhost', ...(options.ca === undefined ? {} : { ca: options.ca }) }, onAnswer)
        : httpRequest(common, onAnswer)
    sent.on('error', reject)
    sent.end(options.body)
  })
}

/** A line's downlink: every non-empty line it says, as it says it. */
export interface HeldStream {
  readonly lines: string[]
  readonly status: () => number | null
  readonly ended: () => boolean
  readonly close: () => void
}

export function holdDownlink(port: number, route: string, headers: Record<string, string>, ca: string): HeldStream {
  const lines: string[] = []
  let status: number | null = null
  let ended = false
  let buffer = ''
  const sent = httpsRequest(
    { host: '127.0.0.1', port, path: route, method: 'GET', headers, ca, servername: 'localhost', agent: false },
    (response) => {
      status = response.statusCode ?? 0
      response.setEncoding('utf8')
      response.on('data', (text: string) => {
        buffer += text
        const parts = buffer.split('\n')
        buffer = parts.pop() ?? ''
        lines.push(...parts.filter((line) => line !== ''))
      })
      response.on('end', () => void (ended = true))
      response.on('close', () => void (ended = true))
    }
  )
  sent.on('error', () => void (ended = true))
  sent.end()
  return { lines, status: () => status, ended: () => ended, close: () => sent.destroy() }
}

/** A line's uplink: a POST whose body is written a line at a time and never finished by us. */
export interface HeldUplink {
  readonly write: (line: string) => void
  readonly close: () => void
  /** The relay ended it: its socket closed under us. */
  readonly ended: () => boolean
}

export function holdUplink(port: number, route: string, headers: Record<string, string>, ca: string): HeldUplink {
  let ended = false
  const sent = httpsRequest(
    { host: '127.0.0.1', port, path: route, method: 'POST', headers: { 'content-type': 'application/x-ndjson', ...headers }, ca, servername: 'localhost', agent: false },
    (response) => response.resume()
  )
  sent.on('error', () => void (ended = true))
  sent.on('close', () => void (ended = true))
  sent.flushHeaders()
  return { write: (line) => void sent.write(`${line}\n`), close: () => sent.destroy(), ended: () => ended }
}

export const until = async (what: () => boolean, why: string, ms = 8000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!what()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${why}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
