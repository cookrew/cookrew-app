import type { IncomingMessage, ServerResponse } from 'node:http'
import { USAGE_ROUTE, readUsagePayload } from '../../src/shared/usage-events'
import { funnelLimiterKey } from './funnel-counts'
import { json, readJsonBody, type BodyResult } from './http'
import type { UsageCounts } from './usage-counts'
import { Limiter, callerAddress } from './v2-limiter'
import { signedIn, type V2Identity } from './v2-http'

/**
 * POST /v1/usage — one install's one finished day of core-flow counts. Open,
 * like /v1/funnel (funnel-routes.ts), and safe the same way: the allowlist is
 * strict (shared/usage-events.ts), the limiter holds no address, the answer
 * echoes nothing, JSON only.
 *
 * GET /v1/usage — the totals, for the account this deployment names
 * (`--usage-owner`, else the funnel's owner). None configured: no route.
 */

/** Six short fields and ten small counts. */
const BODY_LIMIT = 1_024
/** One request per install per day is the whole design; 30 a minute is a whole NAT. */
const PER_MINUTE = 30
const BODY_DEADLINE_MS = 10_000

export interface UsageMount {
  readonly counts: UsageCounts
  readonly owner: string
  readonly perMinute?: number
  readonly trustedProxies?: readonly string[]
  readonly bodyMs?: number
}

const PRIVATE = { 'cache-control': 'private, no-store', vary: 'cookie, authorization' }

export interface UsageRoute {
  readonly handle: (request: IncomingMessage, response: ServerResponse, pathname: string) => boolean
}

const readWithin = async (request: IncomingMessage, ms: number): Promise<BodyResult> => {
  const deadline = setTimeout(() => request.destroy(new Error('body deadline')), ms)
  try {
    return await readJsonBody(request, BODY_LIMIT)
  } finally {
    clearTimeout(deadline)
  }
}

export function createUsageRoute(mount: UsageMount, v2: V2Identity | undefined): UsageRoute {
  const limiter = new Limiter(mount.perMinute ?? PER_MINUTE)

  const take = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const address = callerAddress(request.headers, request.socket.remoteAddress, mount.trustedProxies ?? [])
    if (!limiter.take(funnelLimiterKey(`usage:${address}`))) return json(response, 429, { error: 'rate_limited' })
    if (!(request.headers['content-type'] ?? '').startsWith('application/json')) {
      return json(response, 415, { error: 'unsupported_media_type' })
    }
    const body = await readWithin(request, mount.bodyMs ?? BODY_DEADLINE_MS)
    if (!body.ok) return json(response, body.reason === 'too_large' ? 413 : 400, { error: body.reason })
    const payload = readUsagePayload(body.value)
    if (payload === null || !mount.counts.acceptsDay(payload.day)) return json(response, 400, { error: 'bad_usage' })
    mount.counts.add(payload)
    response.writeHead(204)
    response.end()
  }

  const read = (request: IncomingMessage, response: ServerResponse): void => {
    if (v2 === undefined || mount.owner === '') return json(response, 404, { error: 'not_found' })
    const signed = signedIn(request, v2)
    if (signed === null) return json(response, 401, { error: 'not_signed_in' }, PRIVATE)
    if (signed.account.username !== mount.owner) return json(response, 403, { error: 'not_owner' }, PRIVATE)
    json(response, 200, mount.counts.totals(), PRIVATE)
  }

  return {
    handle: (request, response, pathname) => {
      if (pathname !== USAGE_ROUTE) return false
      if (request.method === 'POST') {
        void take(request, response).catch(() => json(response, 500, { error: 'failed' }))
        return true
      }
      if (request.method === 'GET') {
        read(request, response)
        return true
      }
      json(response, 405, { error: 'method_not_allowed' })
      return true
    }
  }
}
