import type { IncomingHttpHeaders } from 'node:http'
import { MAX_OUTPUT_FIELDS, type ModelRoute } from './estimate'

/**
 * WHAT A MODEL CALL MAY SAY, per route. JSON only. Only the top-level fields
 * a route knows go upstream; any other is DROPPED, never forwarded (clients
 * add fields over time: Claude Code's output_config failed every turn while
 * an unknown field was a refusal, found end to end 2026-11-29). No state the upstream
 * keeps between calls (Responses' previous_response_id, conversation, stored
 * prompts, background runs, storing at all; Anthropic's containers and MCP
 * servers): one user's sub-key could otherwise reach state another made,
 * until isolation between sub-keys is proven. A Responses call is forwarded
 * with store: false, so nothing is kept to be referred to later.
 */

const COMMON_OPENAI = ['model', 'stream', 'stream_options', 'temperature', 'top_p', 'tools', 'tool_choice', 'parallel_tool_calls', 'user', 'top_logprobs']

const FIELDS: Readonly<Record<ModelRoute, ReadonlySet<string>>> = {
  chat: new Set([
    ...COMMON_OPENAI,
    'messages',
    'max_tokens',
    'max_completion_tokens',
    'n',
    'stop',
    'presence_penalty',
    'frequency_penalty',
    'logit_bias',
    'logprobs',
    'response_format',
    'seed',
    'reasoning_effort',
    'thinking',
    'store'
  ]),
  responses: new Set([...COMMON_OPENAI, 'input', 'instructions', 'max_output_tokens', 'text', 'reasoning', 'metadata', 'truncation', 'include', 'store', 'service_tier', 'prompt_cache_key', 'safety_identifier', 'background']),
  messages: new Set([
    'model',
    'messages',
    'system',
    'max_tokens',
    'metadata',
    'stop_sequences',
    'stream',
    'temperature',
    'top_p',
    'top_k',
    'tools',
    'tool_choice',
    'thinking',
    'service_tier',
    'context_management',
    'output_format',
    'output_config'
  ])
}

/** State an upstream keeps between calls, refused by name with a reason. */
const STATEFUL: Readonly<Record<string, string>> = {
  previous_response_id: 'Cookrew Cloud does not continue stored responses (previous_response_id).',
  conversation: 'Cookrew Cloud does not keep conversations upstream (conversation).',
  prompt: 'Cookrew Cloud does not use stored prompts (prompt).',
  container: 'Cookrew Cloud does not offer containers (container).',
  mcp_servers: 'Cookrew Cloud does not connect models to MCP servers (mcp_servers).'
}

const isTokens = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0

export type Validated = { readonly ok: true; readonly body: Readonly<Record<string, unknown>> } | { readonly ok: false; readonly message: string }

export const isJson = (headers: IncomingHttpHeaders): boolean => /^application\/json\s*(?:;|$)/i.test(String(headers['content-type'] ?? ''))

export function validateBody(route: ModelRoute, body: Readonly<Record<string, unknown>>): Validated {
  const stateful = Object.keys(body).find((field) => STATEFUL[field] !== undefined)
  if (stateful !== undefined) return { ok: false, message: STATEFUL[stateful] }
  // Only what the route knows is kept: an unknown field is dropped, never forwarded.
  const known = Object.fromEntries(Object.entries(body).filter(([field]) => FIELDS[route].has(field)))
  const badMax = MAX_OUTPUT_FIELDS[route].find((field) => body[field] !== undefined && !isTokens(body[field]))
  if (badMax !== undefined) return { ok: false, message: `${badMax} must be a positive whole number.` }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') return { ok: false, message: 'stream must be true or false.' }
  if (body.n !== undefined && body.n !== 1) return { ok: false, message: 'Cookrew Cloud answers one choice per call (n: 1).' }
  if (body.store !== undefined && body.store !== false) return { ok: false, message: 'Cookrew Cloud does not store responses upstream (store must be false).' }
  if (body.background !== undefined && body.background !== false) return { ok: false, message: 'Cookrew Cloud does not run responses in the background.' }
  return { ok: true, body: route === 'responses' ? { ...known, store: false } : known }
}

/** Claude Code's `?beta=true` on messages, and nothing else of the client's query. */
export const forwardedQuery = (route: ModelRoute, search: string): string => (route === 'messages' && new URLSearchParams(search).get('beta') === 'true' ? '?beta=true' : '')

/** Anthropic betas the gateway passes on; any other is dropped (tools that reach files, MCP or code execution among them). */
export const KNOWN_BETAS: ReadonlySet<string> = new Set([
  'claude-code-20250219',
  'interleaved-thinking-2025-05-14',
  'fine-grained-tool-streaming-2025-05-14',
  'token-efficient-tools-2025-02-19',
  'prompt-caching-2024-07-31',
  'context-management-2025-06-27',
  'context-1m-2025-08-07',
  'extended-cache-ttl-2025-04-11',
  'output-128k-2025-02-19',
  'effort-2025-11-24'
])

export const forwardedBetas = (value: unknown): string | null => {
  const kept = String(value ?? '')
    .split(',')
    .map((beta) => beta.trim())
    .filter((beta) => KNOWN_BETAS.has(beta))
  return kept.length > 0 ? kept.join(',') : null
}
