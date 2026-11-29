import type http from 'node:http'
import { SHARE_DONE_BODY_MAX, SHARE_ID_PATTERN, SHARE_PART_BODY_MAX, SHARE_SLUG_PATTERN } from '../../shared/sandbox-share'
import { readJson, respondJson } from '../mobile-http'
import type { ShareSink } from './sink'

/**
 * A SANDBOX DEVICE'S SHARE ROUTES ON ITS LOCAL API (2026-11-29), reached from
 * the owner's other machines by the machine call (shared/remote-machine-calls.ts
 * lets exactly these three through). Only where this app runs as a sandbox
 * device: anywhere else they answer 404. Then the owner's pairing only.
 *
 *   POST /api/share/<shareId>/part   { index, data }
 *   POST /api/share/<shareId>/done   { parts, size, sha256, name, slug, task?, replace? }
 *   GET  /api/share/<slug>/patch
 */

export interface ShareRouteDeps {
  /** Null where this app is no sandbox device. */
  readonly sink: ShareSink | null
  readonly owner: boolean
}

const PART = new RegExp(`^/api/share/(${SHARE_ID_PATTERN})/part$`)
const DONE = new RegExp(`^/api/share/(${SHARE_ID_PATTERN})/done$`)
const PATCH = new RegExp(`^/api/share/(${SHARE_SLUG_PATTERN})/patch$`)

export const NOT_A_SANDBOX = { ok: false, why: 'This device is not a sandbox.' } as const

/** True when the request was one of these routes and has been answered. */
export async function handleShareRoutes(request: http.IncomingMessage, response: http.ServerResponse, url: URL, deps: ShareRouteDeps): Promise<boolean> {
  if (!url.pathname.startsWith('/api/share/')) return false
  const part = PART.exec(url.pathname)
  const done = DONE.exec(url.pathname)
  const patch = PATCH.exec(url.pathname)
  if (!part && !done && !patch) {
    if (deps.sink === null) return false
    respondJson(response, 404, { ok: false, why: 'No such share route.' })
    return true
  }
  if (deps.sink === null) {
    respondJson(response, 404, NOT_A_SANDBOX)
    return true
  }
  const method = request.method ?? 'GET'
  if ((patch && method !== 'GET') || (!patch && method !== 'POST')) {
    respondJson(response, 405, { ok: false, why: 'method not allowed' })
    return true
  }
  if (!deps.owner) {
    respondJson(response, 403, { ok: false, why: 'owner pairing required' })
    return true
  }
  if (patch) {
    const answer = await deps.sink.patch(patch[1] as string)
    respondJson(response, answer.status, answer.body)
    return true
  }
  let body: unknown
  try {
    body = await readJson<unknown>(request, part ? SHARE_PART_BODY_MAX : SHARE_DONE_BODY_MAX)
  } catch {
    respondJson(response, 413, { ok: false, why: 'The request was too large or could not be read.' })
    return true
  }
  const answer = part ? deps.sink.part(part[1] as string, body) : await deps.sink.done((done as RegExpExecArray)[1] as string, body)
  respondJson(response, answer.status, answer.body)
  return true
}
