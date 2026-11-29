import type { IncomingMessage, ServerResponse } from 'node:http'
import { readBody } from './body'
import type { GlobalCap } from './global-cap'
import { offeredModel } from './models'
import { PAUSED_SENTENCE } from './refusal'
import { sendRefusal } from './respond'
import type { SubKeys } from './sub-keys'
import type { Forwarded, Upstream } from './upstream'

/**
 * A MODEL CALL, after the pass: the body (capped), its model (offered, or
 * 403 before anything goes upstream), the global cap, the user's own
 * sub-key, and the upstream. A sub-key the upstream calls unknown is dropped
 * and made again, once, before the request is given up as unavailable.
 */

export interface ProxyDeps {
  readonly models: readonly string[]
  readonly globalCap: Pick<GlobalCap, 'paused'>
  readonly subKeys: SubKeys
  readonly upstream: Upstream
  readonly bodyMaxBytes: number
}

export interface ProxyCall {
  readonly user: string
  readonly surface: 'openai' | 'anthropic'
  readonly upstreamPath: string
  readonly search: string
}

export interface Proxied {
  readonly status: number
  readonly model?: string
  readonly code?: string
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const parsed = (body: Buffer): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

async function forwardWithKey(deps: ProxyDeps, call: ProxyCall, body: Buffer, req: IncomingMessage, res: ServerResponse): Promise<Forwarded> {
  for (const attempt of [1, 2]) {
    let key
    try {
      key = await deps.subKeys.keyFor(call.user)
    } catch {
      return { kind: 'unavailable' }
    }
    const outcome = await deps.upstream.forward({ surface: call.surface, path: `${call.upstreamPath}${call.search}`, body, clientHeaders: req.headers, apiKey: key.apiKey }, res)
    if (outcome.kind !== 'bad_key') return outcome
    await deps.subKeys.forget(call.user, key.id)
    if (attempt === 2) break
  }
  return { kind: 'unavailable' }
}

export async function proxyCall(deps: ProxyDeps, call: ProxyCall, req: IncomingMessage, res: ServerResponse): Promise<Proxied> {
  const { surface } = call
  const read = await readBody(req, deps.bodyMaxBytes)
  if (!read.ok) {
    if (read.reason === 'aborted') return { status: 499, code: 'aborted' }
    return { status: sendRefusal(res, surface, 'request_too_large', { headers: { connection: 'close' } }), code: 'request_too_large' }
  }
  const json = parsed(read.body)
  if (json === null) return { status: sendRefusal(res, surface, 'invalid_request'), code: 'invalid_request' }
  const model = offeredModel(json.model, deps.models)
  if (model === null) return { status: sendRefusal(res, surface, 'model_not_offered'), code: 'model_not_offered' }
  if (deps.globalCap.paused()) return { status: sendRefusal(res, surface, 'global_daily_limit'), model, code: 'global_daily_limit' }
  const outbound = Buffer.from(JSON.stringify({ ...json, model }), 'utf8')
  const outcome = await forwardWithKey(deps, call, outbound, req, res)
  switch (outcome.kind) {
    case 'answered':
      return { status: outcome.status, model }
    case 'quota':
      return { status: sendRefusal(res, surface, 'user_daily_limit'), model, code: 'user_daily_limit' }
    case 'paused':
      return { status: sendRefusal(res, surface, 'user_daily_limit', { message: PAUSED_SENTENCE }), model, code: 'user_paused' }
    default:
      return { status: sendRefusal(res, surface, 'upstream_unavailable'), model, code: 'upstream_unavailable' }
  }
}
