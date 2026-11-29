import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Admission, ByteBudget } from './admission'
import { readBody } from './body'
import { planCall, type ModelRoute } from './estimate'
import type { Ledger } from './ledger'
import type { Log } from './log'
import { offeredModel } from './models'
import { creditsFor, type Prices } from './prices'
import { LEDGER_SENTENCE, PAUSED_SENTENCE } from './refusal'
import { sendRefusal } from './respond'
import { IssuanceLimited, type SubKeys } from './sub-keys'
import type { Charge, Forwarded, Upstream } from './upstream'
import { forwardedQuery, isJson, validateBody } from './validate'

/**
 * A MODEL CALL, after the pass and the rate limit:
 *
 *   1. a place among the calls in flight (the user's and everyone's bounds)
 *   2. JSON, its body read within the size cap and the shared byte budget
 *   3. the route's fields only, an offered model
 *   4. the worst case reserved in the ledger, within both daily caps
 *   5. the user's own sub-key, and the upstream
 *   6. the reservation settled: from the answer's usage, at the reservation
 *      when none was said, at nothing when the upstream refused
 *
 * A sub-key the upstream refuses (401) is replaced only if the key API shows
 * it gone (sub-keys.ts · confirmLost); then the call is tried once more.
 */

export interface ProxyDeps {
  readonly models: readonly string[]
  readonly prices: Prices
  readonly defaultMaxOutputTokens: number
  readonly admission: Admission
  readonly budget: ByteBudget
  readonly ledger: Ledger
  readonly subKeys: SubKeys
  readonly upstream: Upstream
  readonly bodyMaxBytes: number
  readonly log: Log
}

export interface ProxyCall {
  readonly user: string
  readonly surface: 'openai' | 'anthropic'
  readonly route: ModelRoute
  readonly upstreamPath: string
  readonly search: string
}

export interface Proxied {
  readonly status: number
  readonly model?: string
  readonly code?: string
  readonly credits?: number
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

type Sent = Forwarded | { readonly kind: 'issuance' } | { readonly kind: 'no_key' }

async function forwardWithKey(deps: ProxyDeps, call: ProxyCall, body: Buffer, req: IncomingMessage, res: ServerResponse): Promise<Sent> {
  for (const attempt of [1, 2]) {
    let key
    try {
      key = await deps.subKeys.keyFor(call.user)
    } catch (error) {
      return error instanceof IssuanceLimited ? { kind: 'issuance' } : { kind: 'no_key' }
    }
    const path = `${call.upstreamPath}${forwardedQuery(call.route, call.search)}`
    const outcome = await deps.upstream.forward({ surface: call.surface, path, body, clientHeaders: req.headers, apiKey: key.apiKey }, res)
    if (outcome.kind !== 'bad_key') return outcome
    deps.log({ ev: 'subkey_refused', user: call.user, note: 'the upstream answered 401 for the sub-key' })
    if (attempt === 2 || !(await deps.subKeys.confirmLost(call.user, key.id))) break
  }
  return { kind: 'bad_key' }
}

const chargeOf = (sent: Sent): Charge => (sent.kind === 'answered' || sent.kind === 'unavailable' ? sent.charge : { kind: 'none' })

/** What a call is settled at: its usage, its reservation when it said none, nothing when it never ran. */
const costOf = (sent: Sent, price: Prices[string], reserved: number): number => {
  const charge = chargeOf(sent)
  return charge.kind === 'usage' ? creditsFor(charge.tokens, price) : charge.kind === 'reservation' ? reserved : 0
}

function answer(res: ServerResponse, call: ProxyCall, sent: Sent, model: string): Proxied {
  const { surface } = call
  switch (sent.kind) {
    case 'answered':
      return { status: sent.status, model }
    case 'quota':
      return { status: sendRefusal(res, surface, 'user_daily_limit'), model, code: 'user_daily_limit' }
    case 'paused':
      return { status: sendRefusal(res, surface, 'user_daily_limit', { message: PAUSED_SENTENCE }), model, code: 'user_paused' }
    case 'issuance':
      return { status: sendRefusal(res, surface, 'busy', { headers: { 'retry-after': '60' } }), model, code: 'issuance_limited' }
    default:
      return { status: sendRefusal(res, surface, 'upstream_unavailable'), model, code: 'upstream_unavailable' }
  }
}

async function admitted(deps: ProxyDeps, call: ProxyCall, req: IncomingMessage, res: ServerResponse): Promise<Proxied> {
  const { surface } = call
  if (!isJson(req.headers)) return { status: sendRefusal(res, surface, 'invalid_request', { message: 'Cookrew Cloud takes JSON only (content-type: application/json).', headers: { connection: 'close' } }), code: 'invalid_request' }
  const read = await readBody(req, deps.bodyMaxBytes, deps.budget)
  if (!read.ok) {
    if (read.reason === 'aborted') return { status: 499, code: 'aborted' }
    const code = read.reason === 'busy' ? 'busy' : 'request_too_large'
    return { status: sendRefusal(res, surface, code, { headers: { connection: 'close' } }), code }
  }
  try {
    const json = parsed(read.body)
    if (json === null) return { status: sendRefusal(res, surface, 'invalid_request'), code: 'invalid_request' }
    const model = offeredModel(json.model, deps.models)
    if (model === null) return { status: sendRefusal(res, surface, 'model_not_offered'), code: 'model_not_offered' }
    const valid = validateBody(call.route, json)
    if (!valid.ok) return { status: sendRefusal(res, surface, 'invalid_request', { message: valid.message }), model, code: 'invalid_request' }
    const price = deps.prices[model]
    const named = { ...valid.body, model }
    const plan = planCall(call.route, named, price, deps.defaultMaxOutputTokens)
    const outbound = plan.outbound
    const held = deps.ledger.reserve(call.user, plan.credits)
    if (!held.ok) {
      if (held.code === 'unwritable') return { status: sendRefusal(res, surface, 'busy', { message: LEDGER_SENTENCE }), model, code: 'ledger_unwritable' }
      return { status: sendRefusal(res, surface, held.code), model, code: held.code }
    }
    let sent: Sent = { kind: 'no_key' }
    try {
      sent = await forwardWithKey(deps, call, outbound, req, res)
    } finally {
      deps.ledger.settle(held.id, costOf(sent, price, plan.credits))
    }
    return { ...answer(res, call, sent, model), credits: costOf(sent, price, plan.credits) }
  } finally {
    deps.budget.give(read.held)
  }
}

export async function proxyCall(deps: ProxyDeps, call: ProxyCall, req: IncomingMessage, res: ServerResponse): Promise<Proxied> {
  const place = deps.admission.enter(call.user)
  if (!place.ok) {
    const code = place.code
    return { status: sendRefusal(res, call.surface, code, { headers: { 'retry-after': '1', connection: 'close' } }), code }
  }
  try {
    return await admitted(deps, call, req, res)
  } finally {
    place.leave()
  }
}
