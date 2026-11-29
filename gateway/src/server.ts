import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { ModelUsage } from '../../src/shared/cloud'
import type { Auth } from './auth'
import type { Log } from './log'
import { anthropicModel, anthropicModelList, offeredModel, openAiModel, openAiModelList } from './models'
import { proxyCall, type ProxyDeps } from './proxy'
import type { RateLimiter } from './rate-limit'
import { surfaceOf, type Surface } from './refusal'
import { sendJson, sendRefusal } from './respond'
import { routeOf, type Route } from './routes'

/**
 * THE GATEWAY'S DOOR. /healthz to anyone; everything else behind a model
 * pass, then the per-user rate limit, then the route. One log line per
 * request: who, which model, the status, how long, and the refusal code.
 */

export interface GatewayDeps extends ProxyDeps {
  readonly auth: Auth
  readonly limiter: RateLimiter
  readonly log: Log
  readonly now?: () => number
}

interface Outcome {
  readonly status: number
  readonly user?: string
  readonly model?: string
  readonly code?: string
  readonly credits?: number
}

/** When the offered models are said to have been created: a fixed day, so the lists never change by themselves. */
const MODELS_CREATED_S = Math.floor(Date.UTC(2026, 10, 29) / 1000)
const MODELS_CREATED_AT = new Date(MODELS_CREATED_S * 1000).toISOString()

function answerModels(deps: GatewayDeps, route: Extract<Route, { kind: 'models' }>, res: ServerResponse): Outcome {
  const { surface, id } = route
  if (id === null) {
    sendJson(res, 200, surface === 'openai' ? openAiModelList(deps.models, MODELS_CREATED_S) : anthropicModelList(deps.models, MODELS_CREATED_AT))
    return { status: 200 }
  }
  const model = offeredModel(id, deps.models)
  if (model === null) return { status: sendRefusal(res, surface, 'model_not_offered'), code: 'model_not_offered' }
  sendJson(res, 200, surface === 'openai' ? openAiModel(model, MODELS_CREATED_S) : anthropicModel(model, MODELS_CREATED_AT))
  return { status: 200, model }
}

async function answerUsage(deps: GatewayDeps, user: string, res: ServerResponse): Promise<Outcome> {
  try {
    const usage = await deps.subKeys.usage(user)
    const answer: ModelUsage = { usedCredit: usage.usedCredit, dailyCredit: usage.dailyCredit, paused: deps.globalCap.paused() }
    sendJson(res, 200, answer)
    return { status: 200, credits: usage.usedCredit }
  } catch {
    return { status: sendRefusal(res, 'plain', 'upstream_unavailable'), code: 'upstream_unavailable' }
  }
}

async function handle(deps: GatewayDeps, req: IncomingMessage, res: ServerResponse): Promise<Outcome> {
  const url = new URL(req.url ?? '/', 'http://gateway.invalid')
  if (url.pathname === '/healthz') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return { status: sendRefusal(res, 'plain', 'method_not_allowed') }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': '2' })
    res.end(req.method === 'HEAD' ? undefined : 'ok')
    return { status: 200 }
  }
  const surface: Surface = surfaceOf(url.pathname)
  const claims = await deps.auth.check(req.headers)
  if (claims === null) return { status: sendRefusal(res, surface, 'unauthenticated'), code: 'unauthenticated' }
  const user = claims.sub
  const found = routeOf(url.pathname)
  if (found === null) return { status: sendRefusal(res, surface, 'not_found'), user, code: 'not_found' }
  if (req.method !== found.method) return { status: sendRefusal(res, surface, 'method_not_allowed', { headers: { allow: found.method } }), user, code: 'method_not_allowed' }
  const take = deps.limiter.take(user, (deps.now ?? Date.now)())
  if (!take.ok) return { status: sendRefusal(res, surface, 'rate_limited', { headers: { 'retry-after': String(take.retryAfterS) } }), user, code: 'rate_limited' }
  const { route } = found
  if (route.kind === 'models') return { ...answerModels(deps, route, res), user }
  if (route.kind === 'usage') return { ...(await answerUsage(deps, user, res)), user }
  const proxied = await proxyCall(deps, { user, surface: route.surface, upstreamPath: route.upstreamPath, search: url.search }, req, res)
  return { ...proxied, user }
}

export function createGatewayHandler(deps: GatewayDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const now = deps.now ?? Date.now
  return (req, res) => {
    const started = now()
    handle(deps, req, res)
      .catch(() => ({ status: sendRefusal(res, surfaceOf(req.url ?? '/'), 'upstream_unavailable'), code: 'internal' }))
      .then((outcome) => deps.log({ ev: 'request', ...outcome, ms: now() - started }))
      .catch(() => undefined)
  }
}

export function createGatewayServer(deps: GatewayDeps): http.Server {
  const server = http.createServer(createGatewayHandler(deps))
  // Behind Caddy, which holds its connections open: outlast its idle timeout.
  server.keepAliveTimeout = 65_000
  server.headersTimeout = 66_000
  return server
}
