import type { GatewayRefusal } from '../../src/shared/cloud'

/**
 * WHAT THE GATEWAY ANSWERS WHEN IT SAYS NO. The contract's codes
 * (GatewayRefusal), plus the plain HTTP answers any server gives (no such
 * route, a body that is not valid here, a body too large, the wrong method,
 * and busy: too many calls at once, or the ledger cannot be written). Shaped
 * for the client on each surface, so it shows the sentence:
 *
 *   /v1/…         OpenAI: { error: { message, type, code, param } }
 *   /anthropic/…  Anthropic: { type: 'error', error: { type, message, code } }
 *   elsewhere     { error: <code>, message }
 */

export type Surface = 'openai' | 'anthropic' | 'plain'
export type RefusalCode = GatewayRefusal | 'not_found' | 'invalid_request' | 'request_too_large' | 'method_not_allowed' | 'busy'

interface Kind {
  readonly status: number
  readonly openai: string
  readonly anthropic: string
  readonly sentence: string
}

const KINDS: Readonly<Record<RefusalCode, Kind>> = {
  unauthenticated: {
    status: 401,
    openai: 'authentication_error',
    anthropic: 'authentication_error',
    sentence: 'Your Cookrew Cloud model pass is missing, expired or revoked. Sign in to Cookrew again to get a new one.'
  },
  model_not_offered: {
    status: 403,
    openai: 'permission_error',
    anthropic: 'permission_error',
    sentence: 'Cookrew Cloud does not offer this model.'
  },
  user_daily_limit: {
    status: 429,
    openai: 'insufficient_quota',
    anthropic: 'rate_limit_error',
    sentence: 'You have used today’s Cookrew Cloud model credit. It renews at midnight, China time (UTC+8).'
  },
  global_daily_limit: {
    status: 429,
    openai: 'insufficient_quota',
    anthropic: 'rate_limit_error',
    sentence: 'Cookrew Cloud has used all of today’s model credit for everyone. It renews at midnight, China time (UTC+8).'
  },
  rate_limited: {
    status: 429,
    openai: 'rate_limit_error',
    anthropic: 'rate_limit_error',
    sentence: 'Too many requests to Cookrew Cloud in a minute. Wait a moment and try again.'
  },
  upstream_unavailable: {
    status: 502,
    openai: 'api_error',
    anthropic: 'api_error',
    sentence: 'Cookrew Cloud could not reach its model provider. Try again in a little while.'
  },
  not_found: { status: 404, openai: 'invalid_request_error', anthropic: 'not_found_error', sentence: 'Cookrew Cloud has no such route.' },
  invalid_request: {
    status: 400,
    openai: 'invalid_request_error',
    anthropic: 'invalid_request_error',
    sentence: 'The request body is not a JSON object.'
  },
  request_too_large: {
    status: 413,
    openai: 'invalid_request_error',
    anthropic: 'request_too_large',
    sentence: 'The request is larger than Cookrew Cloud takes (10 MB).'
  },
  busy: {
    status: 503,
    openai: 'api_error',
    anthropic: 'overloaded_error',
    sentence: 'Cookrew Cloud is busy right now. Try again in a moment.'
  },
  method_not_allowed: {
    status: 405,
    openai: 'invalid_request_error',
    anthropic: 'invalid_request_error',
    sentence: 'Cookrew Cloud does not answer this method here.'
  }
}

export const surfaceOf = (pathname: string): Surface =>
  pathname.startsWith('/anthropic/') ? 'anthropic' : pathname.startsWith('/v1/') ? 'openai' : 'plain'

export interface Refusal {
  readonly status: number
  readonly body: unknown
}

export function refusal(surface: Surface, code: RefusalCode, message?: string): Refusal {
  const kind = KINDS[code]
  const sentence = message ?? kind.sentence
  if (surface === 'openai') return { status: kind.status, body: { error: { message: sentence, type: kind.openai, code, param: null } } }
  if (surface === 'anthropic') return { status: kind.status, body: { type: 'error', error: { type: kind.anthropic, message: sentence, code } } }
  return { status: kind.status, body: { error: code, message: sentence } }
}

/** The sentence when the ledger cannot be written, so nothing is admitted. */
export const LEDGER_SENTENCE = 'Cookrew Cloud cannot record usage right now, so it is not taking calls. Try again in a little while.'

/** The sentence for a user whose own sub-key the provider has switched off. */
export const PAUSED_SENTENCE = 'Cookrew Cloud has paused model access for your account.'
