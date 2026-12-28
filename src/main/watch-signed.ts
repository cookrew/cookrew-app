// A WATCH'S REQUEST, SIGNED INSTEAD OF CARRYING ITS TOKEN (board L855, 2026-12-29).
//
// On the home network a watch speaks plain HTTP, and every request carried its token: whoever could listen
// there, or stand between, had it for good, and a token speaks to the agents. Now the token stays on both
// sides and signs. A signature is good for one request, once, for a few minutes, at one address: it cannot be
// used for another request, and heard, it is worth nothing. What it does not do is hide: the cards still
// cross in the clear, and somebody between can read an answer, or change what the watch is shown.
//
// The watch side is Client.swift · signature; byte for byte the same words are signed.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type http from 'node:http'
import { holdBody, readBytes } from './mobile-http'

export const WATCH_SIGNED_HEADER = 'x-cookrew-watch-signed'
/** How far a signature's time may be from this Mac's: the watch goes by the Mac's own clock (its hello). */
export const SIGNED_WINDOW_MS = 5 * 60_000
/** A watch asks every few seconds; far above that, still bounded. Only true signatures are remembered. */
const NONCES_MAX = 20_000
const BODY_MAX = 1_000_000
const HEADER_RE = /^1 (\d{10,16}) ([A-Za-z0-9_-]{16,64}) ([A-Za-z0-9_-]{43}) ([A-Za-z0-9_-]{43}) (\S{1,255})$/

export interface SignedParts {
  readonly method: string
  /** Path and query as they stand on the request line. */
  readonly target: string
  readonly host: string
  readonly ts: string
  readonly nonce: string
  /** SHA-256 of the body, base64url; of nothing when there is none. */
  readonly body: string
}

export const bodyDigest = (body: Buffer): string => createHash('sha256').update(body).digest('base64url')

export const signedMac = (token: string, p: SignedParts): string =>
  createHmac('sha256', token).update(['cookrew-watch-request/1', p.method, p.target, p.host, p.ts, p.nonce, p.body].join('\n')).digest('base64url')

const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export interface SignedDeps {
  /** The token held for the watch that this holds for; null when it holds for none. */
  tokenThat(signs: (token: string) => boolean): string | null
  /** Is this an address of this Mac's, and the one the request came in on? */
  askedHere(host: string, arrivedAt: string | undefined): boolean
  now?(): number
}

export class SignedRequests {
  /** nonce → until when it may not come again. */
  private readonly spent = new Map<string, number>()

  constructor(private readonly deps: SignedDeps) {}

  /** The token whose signature this request truly carries, its body read and checked; null for every other. */
  async tokenOf(request: http.IncomingMessage): Promise<string | null> {
    const header = request.headers[WATCH_SIGNED_HEADER]
    const said = typeof header === 'string' ? HEADER_RE.exec(header) : null
    if (!said) return null
    const [, ts, nonce, body, mac, host] = said
    const now = (this.deps.now ?? Date.now)()
    if (Math.abs(now - Number(ts)) > SIGNED_WINDOW_MS || !this.deps.askedHere(host, request.socket?.localAddress)) return null
    const parts: SignedParts = { method: request.method ?? 'GET', target: request.url ?? '', host, ts, nonce, body }
    const token = this.deps.tokenThat((held) => same(signedMac(held, parts), mac))
    if (token === null || !this.spend(nonce, now)) return null
    const bytes = await readBytes(request, BODY_MAX)
    if (!same(bodyDigest(bytes), body)) return null
    holdBody(request, bytes)
    return token
  }

  private spend(nonce: string, now: number): boolean {
    for (const [one, until] of this.spent) {
      if (until > now && this.spent.size < NONCES_MAX) break
      this.spent.delete(one)
    }
    if (this.spent.has(nonce)) return false
    this.spent.set(nonce, now + 2 * SIGNED_WINDOW_MS)
    return true
  }
}
