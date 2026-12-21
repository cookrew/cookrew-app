/**
 * A PERSON'S REMOTE MCP ENDPOINT (design docs/artifact-mcp-design-2026-12-22 · B7): what the
 * registry's authorization server (registry/src/mcp-oauth.ts), its edge
 * (registry/src/mcp-edge.ts) and the person's machine (src/main/artifact-mcp-remote.ts) agree on.
 *
 *   resource   https://<registry api>/u/<handle>/mcp, one per person. A token is minted for
 *              exactly that resource (RFC 8707) and the machine refuses any other audience.
 *   token      `${base64url(JSON claims)}.${base64url(ed25519 signature)}`, signed with the
 *              registry's identity key (the same key a door's `call` token is checked with),
 *              typ 'mcp-access' and scope 'mcp', which no other verifier of that key accepts.
 *   cid        the connection: one client's consent. The machine binds each cid to one workspace.
 */

export const MCP_TOKEN_TYP = 'mcp-access'

/** What a connected client may do; each tool needs one (src/main/artifact-mcp-remote.ts · TOOL_SCOPE). */
export const MCP_SCOPES = ['artifact:publish', 'handoff', 'feedback:read', 'feedback:write'] as const
export type McpScope = (typeof MCP_SCOPES)[number]
/** Asked for when a client names no scope: everything but writing in the person's threads. */
export const MCP_DEFAULT_SCOPES: readonly McpScope[] = ['artifact:publish', 'handoff', 'feedback:read']

export const MCP_TOKEN_TTL_MS = 60 * 60 * 1000

export interface McpAccessClaims {
  readonly typ: typeof MCP_TOKEN_TYP
  readonly scope: 'mcp'
  /** The person whose endpoint this is (their handle). */
  readonly sub: string
  /** The resource it was minted for. */
  readonly aud: string
  readonly scopes: readonly McpScope[]
  readonly cid: string
  /** The client's own name, as it registered (shown to the person). */
  readonly client: string
  readonly iat: number
  readonly exp: number
}

const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

/** The person's resource URL at a registry's API origin. */
export function mcpResourceFor(apiOrigin: string, handle: string): string {
  return `${apiOrigin.replace(/\/+$/, '')}/u/${handle}/mcp`
}

/** The path the Protected Resource Metadata of that resource is served at (RFC 9728 §3.1). */
export const mcpMetadataPath = (handle: string): string => `/.well-known/oauth-protected-resource/u/${handle}/mcp`

export const isMcpScope = (value: unknown): value is McpScope => typeof value === 'string' && (MCP_SCOPES as readonly string[]).includes(value)

/** A space-separated scope string as scopes; null when any is unknown. Empty: the default. */
export function readMcpScopes(raw: unknown): McpScope[] | null {
  if (raw === undefined || raw === null || raw === '') return [...MCP_DEFAULT_SCOPES]
  if (typeof raw !== 'string') return null
  const said = [...new Set(raw.split(' ').filter((one) => one !== ''))]
  return said.every(isMcpScope) ? said : null
}

/**
 * The claims of a token's body, checked for shape, time, audience and subject; null otherwise.
 * The SIGNATURE is the caller's to check first (registry-token.ts · registrySignatureHolds).
 */
export function readMcpClaims(token: string, expect: { readonly aud: string; readonly sub: string; readonly now: number }): McpAccessClaims | null {
  const [body] = token.split('.')
  if (!body) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const c = parsed as Record<string, unknown>
  if (c.typ !== MCP_TOKEN_TYP || c.scope !== 'mcp') return null
  if (typeof c.exp !== 'number' || !Number.isFinite(c.exp) || c.exp <= expect.now) return null
  if (typeof c.iat !== 'number' || c.iat > expect.now + 60_000) return null
  if (c.aud !== expect.aud || c.sub !== expect.sub || typeof c.sub !== 'string' || !HANDLE.test(c.sub)) return null
  if (typeof c.cid !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(c.cid)) return null
  if (typeof c.client !== 'string' || c.client.length > 80) return null
  if (!Array.isArray(c.scopes) || !c.scopes.every(isMcpScope)) return null
  return { typ: MCP_TOKEN_TYP, scope: 'mcp', sub: c.sub, aud: c.aud, scopes: c.scopes as McpScope[], cid: c.cid, client: c.client, iat: c.iat, exp: c.exp }
}
