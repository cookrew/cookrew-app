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
import { answerOps, isOpsPath, opsOperator, type OpsDeps } from './ops'

/**
 * THE GATEWAY'S DOOR. /healthz to anyone; everything else behind a model
 * pass, then the per-user rate limit, then the route. One log line per
 * request: who, which model, the status, how long, and the refusal code.
 */

export interface GatewayDeps extends ProxyDeps {
  readonly userDailyCredit: number
  readonly auth: Auth
  readonly limiter: RateLimiter
  readonly log: Log
  readonly now?: () => number
  /** The operator's read (ops.ts); absent, its path is as unknown as any other. */
  readonly ops?: OpsDeps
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

/** The user's day, from the ledger (ledger.ts): the authority for both caps. */
function answerUsage(deps: GatewayDeps, user: string, res: ServerResponse): Outcome {
  const usedCredit = deps.ledger.spent(user)
  const answer: ModelUsage = { usedCredit, dailyCredit: deps.userDailyCredit, paused: deps.ledger.paused() }
  sendJson(res, 200, answer)
  return { status: 200, credits: usedCredit }
}

async function handle(deps: GatewayDeps, req: IncomingMessage, res: ServerResponse): Promise<Outcome> {
  const url = new URL(req.url ?? '/', 'http://gateway.invalid')
  if (url.pathname === '/healthz') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return { status: sendRefusal(res, 'plain', 'method_not_allowed') }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': '2' })
    res.end(req.method === 'HEAD' ? undefined : 'ok')
    return { status: 200 }
  }
  // An ops pass is no model pass: its route checks its own; anyone else goes on to the ordinary door below.
  if (deps.ops !== undefined && isOpsPath(url.pathname)) {
    const who = await opsOperator(deps.ops, req)
    if (who !== null) return answerOps(deps.ops, who, req, res)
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
  if (route.kind === 'usage') return { ...answerUsage(deps, user, res), user }
  const proxied = await proxyCall(deps, { user, surface: route.surface, route: route.model, upstreamPath: route.upstreamPath, search: url.search }, req, res)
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
