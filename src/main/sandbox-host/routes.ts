import type http from 'node:http'
import { readJson, respondJson } from '../mobile-http'
import type { SandboxHost } from './host'

/**
 * A HOST'S SANDBOXES ON ITS LOCAL API, for another machine of the account
 * (shared/remote-machine-calls.ts lets exactly these three through) and the
 * owner's own pages. The owner's pairing only: a wall token, a watch, a served
 * caller or an admitted stranger gets 403 before anything is asked of E2B.
 *
 *   GET  /api/sandboxes               the list (404 on a computer that makes none)
 *   POST /api/sandboxes               make one: { name?, firstTask? }
 *   POST /api/sandboxes/<id>/destroy  take one away
 */

export interface SandboxRouteDeps {
  /** Null where the app has no host module at all. */
  readonly host: SandboxHost | null
  /** The request carries the owner's own pairing. */
  readonly owner: boolean
}

const DESTROY = /^\/api\/sandboxes\/([A-Za-z0-9_-]{1,128})\/destroy$/
/** A name and a first task: far under this. */
const BODY_MAX = 16 * 1024

export const NOT_A_HOST = { error: 'not a sandbox host' } as const

/** True when the request was one of these routes and has been answered. */
/** What a caller hears when the host itself failed: the detail stays in this machine's log. */
export const HOST_FAILED = { ok: false, why: 'This computer could not reach its sandboxes just now. Try again in a moment.' } as const

export async function handleSandboxRoutes(request: http.IncomingMessage, response: http.ServerResponse, url: URL, deps: SandboxRouteDeps): Promise<boolean> {
  try {
    return await sandboxRoute(request, response, url, deps)
  } catch (error) {
    // An SDK or file error can carry paths and hosts: logged here, never answered.
    console.error('A sandbox request failed:', error instanceof Error ? error.message.replace(/e2b_[A-Za-z0-9]+/g, 'e2b_<key>') : 'unknown')
    if (!response.headersSent) respondJson(response, 500, HOST_FAILED)
    return true
  }
}

async function sandboxRoute(request: http.IncomingMessage, response: http.ServerResponse, url: URL, deps: SandboxRouteDeps): Promise<boolean> {
  const method = request.method ?? 'GET'
  const listOrCreate = url.pathname === '/api/sandboxes'
  const destroy = url.pathname.match(DESTROY)
  if (!listOrCreate && destroy === null) return false
  if ((listOrCreate && method !== 'GET' && method !== 'POST') || (destroy !== null && method !== 'POST')) {
    respondJson(response, 405, { error: 'method not allowed' })
    return true
  }
  if (!deps.owner) {
    respondJson(response, 403, { error: 'owner pairing required' })
    return true
  }
  const host = deps.host
  if (host === null || !host.available()) {
    respondJson(response, 404, NOT_A_HOST)
    return true
  }
  if (destroy !== null) {
    const answer = await host.destroy(destroy[1])
    respondJson(response, answer.ok ? 200 : 409, answer)
    return true
  }
  if (method === 'GET') {
    const answer = await host.list()
    respondJson(response, answer.ok ? 200 : 502, answer.ok ? { ok: true, sandboxes: answer.value } : answer)
    return true
  }
  let body: { name?: unknown; firstTask?: unknown }
  try {
    const read = await readJson<unknown>(request, BODY_MAX)
    body = typeof read === 'object' && read !== null && !Array.isArray(read) ? (read as typeof body) : {}
  } catch {
    respondJson(response, 400, { ok: false, why: 'The request could not be read.' })
    return true
  }
  // Only these two: a model or anything else is this computer's to choose.
  const answer = await host.create({ name: body.name, firstTask: body.firstTask })
  respondJson(response, answer.ok ? 201 : 409, answer)
  return true
}
