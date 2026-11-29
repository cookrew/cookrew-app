/**
 * WHAT THE GATEWAY ANSWERS, by path. Model calls go upstream to the same path
 * (found by a live probe of 51kik.com, 2026-11-29: `/anthropic/v1/messages`
 * answers and streams, `/anthropic/messages` is 404; `/v1/chat/completions`
 * and `/v1/responses` both stream). The model lists and usage are the
 * gateway's own. Anything else is 404.
 */

import type { ModelRoute } from './estimate'

export type Route =
  | { readonly kind: 'proxy'; readonly surface: 'openai' | 'anthropic'; readonly model: ModelRoute; readonly upstreamPath: string }
  | { readonly kind: 'models'; readonly surface: 'openai' | 'anthropic'; readonly id: string | null }
  | { readonly kind: 'usage' }

const PROXIED: Readonly<Record<string, Route>> = {
  '/v1/chat/completions': { kind: 'proxy', surface: 'openai', model: 'chat', upstreamPath: '/v1/chat/completions' },
  '/v1/responses': { kind: 'proxy', surface: 'openai', model: 'responses', upstreamPath: '/v1/responses' },
  '/anthropic/v1/messages': { kind: 'proxy', surface: 'anthropic', model: 'messages', upstreamPath: '/anthropic/v1/messages' }
}

const MODEL_LISTS: readonly (readonly ['openai' | 'anthropic', string])[] = [
  ['openai', '/v1/models'],
  ['anthropic', '/anthropic/v1/models']
]

/** The route a path names, and the one method it takes; null for none. */
export function routeOf(pathname: string): { readonly route: Route; readonly method: 'GET' | 'POST' } | null {
  const proxied = PROXIED[pathname]
  if (proxied !== undefined) return { route: proxied, method: 'POST' }
  if (pathname === '/cookrew/usage') return { route: { kind: 'usage' }, method: 'GET' }
  for (const [surface, list] of MODEL_LISTS) {
    if (pathname === list) return { route: { kind: 'models', surface, id: null }, method: 'GET' }
    if (pathname.startsWith(`${list}/`) && pathname.length > list.length + 1) {
      const id = safeDecode(pathname.slice(list.length + 1))
      return id === null ? null : { route: { kind: 'models', surface, id }, method: 'GET' }
    }
  }
  return null
}

const safeDecode = (text: string): string | null => {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}
