import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OpsAudit } from './ops-audit'
import type { FetchLike } from './ops-gateway'
import { opsSummary, opsUsers, readPaging, type OpsSources } from './ops-view'
import { signedIn, v2Json, type Signed, type V2Identity } from './v2-http'

/**
 * GET /v2/ops/users?page=&limit=   registered users, newest first, paged
 * GET /v2/ops/summary              registered, seen in 1/7/30 days, sandboxes vs capacity
 *
 * THE OPERATOR, AND NOBODY ELSE. The registry has no site-wide owner role, so
 * the account allowed is named at boot (`--ops-owner`, else the funnel's owner),
 * as /v1/funnel and /v1/usage are. None named: the routes do not exist. Anyone
 * else, signed in or not, is not answered here at all: the /v2 router answers
 * them as it answers any unknown path (a 404, or a 403 for a foreign write), so
 * nobody learns the panel is there by asking (security review L1). Read-only (ops-view.ts says what
 * is never in an answer).
 */

export const OPS_USERS_ROUTE = '/v2/ops/users'
export const OPS_SUMMARY_ROUTE = '/v2/ops/summary'

export interface OpsMount {
  readonly owner: string
  /** Where each read is written down (ops-audit.ts). */
  readonly audit: OpsAudit
  /** The model gateway the page asks for spend (ops-page.ts); absent, no spend columns. */
  readonly modelsOrigin?: string | null
  readonly fetcher?: FetchLike
}

/** The signed-in operator behind a request, or null for anyone else. */
export function opsCaller(request: IncomingMessage, v2: V2Identity, owner: string): Signed | null {
  if (owner === '') return null
  const signed = signedIn(request, v2)
  return signed !== null && signed.account.username === owner ? signed : null
}

export const opsSources = (v2: V2Identity): OpsSources => ({
  accounts: v2.accounts,
  orders: v2.cloud.orders,
  rooms: v2.rooms.store,
  now: v2.now
})

export interface OpsRoute {
  readonly handle: (request: IncomingMessage, response: ServerResponse, url: URL) => boolean
}

/**
 * THE OPERATOR MUST ALREADY EXIST (security review M1). A name nobody holds
 * would be the panel of whoever registers it first: the routes and the page
 * mount only when the named account is there at boot, and main.ts reserves
 * the name so it can never be claimed fresh.
 */
export const opsOwnerHeld = (v2: V2Identity | undefined, owner: string): v2 is V2Identity =>
  v2 !== undefined && owner !== '' && v2.accounts.get(owner) !== null

export function createOpsRoute(mount: OpsMount, v2: V2Identity | undefined): OpsRoute | null {
  if (!opsOwnerHeld(v2, mount.owner)) return null
  return {
    handle: (request, response, url) => {
      const path = url.pathname
      if (path !== OPS_USERS_ROUTE && path !== OPS_SUMMARY_ROUTE) return false
      const caller = request.method === 'GET' ? opsCaller(request, v2, mount.owner) : null
      if (caller === null) return false
      const sources = opsSources(v2)
      const by = caller.account.username
      if (path === OPS_SUMMARY_ROUTE) {
        mount.audit.record({ at: v2.now(), by, route: path })
        v2Json(response, 200, opsSummary(sources))
        return true
      }
      const { page, limit } = readPaging(url.searchParams)
      mount.audit.record({ at: v2.now(), by, route: path, page })
      v2Json(response, 200, opsUsers(sources, page, limit))
      return true
    }
  }
}
