import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OpsAudit } from './ops-audit'
import { fetchOpsUsage, type FetchLike } from './ops-gateway'
import { readSort, renderOpsPage, rowsOf } from './ops-page-render'
import { opsCaller, opsOwnerHeld, opsSources } from './ops-routes'
import { opsSummary, opsUsers, OPS_PAGE_MAX } from './ops-view'
import { refuse, type V2Identity } from './v2-http'

/**
 * GET /ops on the auth host (owner 2026-12-20): the operator's panel. The
 * auth host because cookrew.dev is a static site that cannot know who reads
 * it, and the session cookie lives here. Signed in as the ops owner: a summary
 * strip and one users table, joined with every user's model spend, which the
 * registry asks the gateway for server-side with an ops pass (ops-gateway.ts).
 * Anyone else is not answered here: the auth host answers them as any unknown
 * path (security review L1). Each view is an audit line.
 *
 * The page carries no script and loads nothing: its CSP says so.
 */

export const OPS_PAGE_PATH = '/ops'
const USERS_SHOWN_MAX = 5_000
const AUDIT_SHOWN = 20

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-store',
  vary: 'cookie',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow'
}

export interface OpsPageMount {
  readonly owner: string
  readonly audit: OpsAudit
  /** The model gateway's origin; null leaves the spend columns empty. */
  readonly modelsOrigin: string | null
  readonly fetcher?: FetchLike
}

export interface OpsPage {
  readonly handle: (request: IncomingMessage, response: ServerResponse, url: URL) => boolean
}

function allUsers(v2: V2Identity): ReturnType<typeof opsUsers>['users'] {
  const sources = opsSources(v2)
  const pages = Math.ceil(Math.min(v2.accounts.everyAccount().length, USERS_SHOWN_MAX) / OPS_PAGE_MAX)
  return Array.from({ length: pages }, (_, i) => opsUsers(sources, i + 1, OPS_PAGE_MAX).users).flat()
}

async function serve(mount: OpsPageMount, v2: V2Identity, viewer: string, response: ServerResponse, url: URL): Promise<void> {
  mount.audit.record({ at: v2.now(), by: viewer, route: OPS_PAGE_PATH })
  const usage = mount.modelsOrigin === null ? null : await fetchOpsUsage(mount.modelsOrigin, v2.tokens.mintOpsPass(viewer), mount.fetcher)
  const html = renderOpsPage({
    summary: opsSummary(opsSources(v2)),
    rows: rowsOf(allUsers(v2), usage),
    usage,
    audit: mount.audit.recent(AUDIT_SHOWN),
    sort: readSort(url.searchParams),
    viewer
  })
  const payload = Buffer.from(html, 'utf8')
  response.writeHead(200, { ...HEADERS, 'content-length': String(payload.byteLength) })
  response.end(payload)
}

export function createOpsPage(mount: OpsPageMount, v2: V2Identity | undefined): OpsPage | null {
  if (!opsOwnerHeld(v2, mount.owner)) return null
  return {
    handle: (request, response, url) => {
      if (url.pathname !== OPS_PAGE_PATH) return false
      // The session cookie only, as every page on the auth host: a bearer is an app's, not a browser's.
      const cookieOnly = request.headers.authorization === undefined
      const caller = request.method === 'GET' && cookieOnly ? opsCaller(request, v2, mount.owner) : null
      if (caller === null) return false
      void serve(mount, v2, caller.account.username, response, url).catch(() => {
        if (!response.headersSent) refuse(response, 500, 'server_error')
        else response.destroy()
      })
      return true
    }
  }
}
