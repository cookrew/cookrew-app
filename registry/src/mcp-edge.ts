import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RelayCaller } from '../../relay/src/gate'
import { MCP_SCOPES, mcpMetadataPath, mcpResourceFor, readMcpClaims, type McpAccessClaims } from '../../src/shared/mcp-access'
import { MCP_EDGE_CALLER } from './v2-canvas-relay'

/**
 * A PERSON'S MCP ENDPOINT ON THE REGISTRY'S API HOST (design · B7), the resource an outside
 * harness is given: `https://<api>/u/<handle>/mcp`, Streamable HTTP. The work is done on the
 * person's own computer (src/main/artifact-mcp-remote.ts); this edge only:
 *
 *   - serves the resource's Protected Resource Metadata (RFC 9728) at
 *     /.well-known/oauth-protected-resource/u/<handle>/mcp, naming the authorization server;
 *   - answers a request with no good token 401, `WWW-Authenticate: Bearer resource_metadata=…`,
 *     which is how a client finds where to authorize;
 *   - checks the token: this registry's signature, typ mcp-access, unexpired, its audience THIS
 *     resource and its subject THIS person (a token for another person's endpoint is refused);
 *   - picks one of the person's computers that holds a line now and carries the request to that
 *     computer's `api/mcp` route over the relay, as the person's caller for that one exchange.
 *
 * The token goes on to the computer unchanged, in Authorization, because the computer is the
 * resource server and checks it again itself; nothing is exchanged for another credential, and
 * the token is never presented to anything else. No computer online: 503 person_offline with a
 * Retry-After, and nothing is kept here.
 */

export interface McpEdgeDeps {
  readonly apiOrigin: string
  readonly issuer: string
  /** Does this registry's key sign the token? (identity.ts · signedHere) */
  readonly signedHere: (token: string) => boolean
  /** One of the person's computers holding a line now (not a sandbox), or null. */
  readonly machineOf: (handle: string) => { readonly id: string; readonly name: string } | null
  /** Carries an exchange to that machine over the relay (v2-canvas-relay.ts · handle). */
  readonly relay: (request: IncomingMessage, response: ServerResponse, parts: string[], url: URL) => boolean
  readonly now?: () => number
}

const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const PRIVATE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): true {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(status, { ...PRIVATE, ...headers, 'content-type': 'application/json', 'content-length': String(payload.byteLength) })
  response.end(payload)
  return true
}

/** The person's verified token claims, or null. */
export function edgeClaims(deps: Pick<McpEdgeDeps, 'apiOrigin' | 'signedHere' | 'now'>, handle: string, authorization: string | undefined): McpAccessClaims | null {
  const token = /^Bearer ([A-Za-z0-9_.-]{20,4096})$/.exec(authorization ?? '')?.[1]
  if (!token || !deps.signedHere(token)) return null
  return readMcpClaims(token, { aud: mcpResourceFor(deps.apiOrigin, handle), sub: handle, now: (deps.now ?? Date.now)() })
}

/** Answered it? False for every other path. */
export function handleMcpEdge(request: IncomingMessage, response: ServerResponse, url: URL, deps: McpEdgeDeps): boolean {
  const method = (request.method ?? 'GET').toUpperCase()
  const meta = /^\/\.well-known\/oauth-protected-resource\/u\/([^/]+)\/mcp$/.exec(url.pathname)
  if (meta) {
    const handle = meta[1]
    if (!HANDLE.test(handle) || method !== 'GET') return send(response, 404, { error: 'not_found' })
    return send(response, 200, {
      resource: mcpResourceFor(deps.apiOrigin, handle),
      authorization_servers: [deps.issuer],
      scopes_supported: [...MCP_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: `${handle}'s Cookrew`
    })
  }
  const at = /^\/u\/([^/]+)\/mcp$/.exec(url.pathname)
  if (!at) return false
  const handle = at[1]
  if (!HANDLE.test(handle)) return send(response, 404, { error: 'not_found' })
  const challenge = `Bearer resource_metadata="${deps.apiOrigin}${mcpMetadataPath(handle)}"`
  const claims = edgeClaims(deps, handle, request.headers.authorization)
  if (claims === null) {
    const presented = request.headers.authorization !== undefined
    return send(response, 401, { error: presented ? 'invalid_token' : 'unauthorized' }, { 'www-authenticate': presented ? `${challenge}, error="invalid_token"` : challenge })
  }
  // Streamable HTTP's server-to-client stream is not offered: every answer comes back on its POST.
  if (method !== 'POST') return send(response, 405, { error: 'method_not_allowed' }, { allow: 'POST' })
  const machine = deps.machineOf(handle)
  if (machine === null) return send(response, 503, { error: 'person_offline', error_description: `${handle} has no computer online just now.` }, { 'retry-after': '60' })
  const caller: RelayCaller = {
    account: handle,
    tokenDevice: machine.id,
    device: { id: `mcp:${claims.cid}`, name: `MCP: ${claims.client}` },
    machines: [machine.id]
  }
  Object.assign(request, { [MCP_EDGE_CALLER]: caller })
  const target = new URL(`/api/m/${encodeURIComponent(machine.id)}/api/mcp`, deps.apiOrigin)
  return deps.relay(request, response, ['api', 'm', machine.id, 'api', 'mcp'], target)
}
