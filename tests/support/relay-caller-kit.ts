import { randomUUID } from 'node:crypto'
import { DEVICE, NODE, ORIGIN, REGISTRY_NOW, TTL, USERNAME, tokenOf } from './relay-pass-line-kit'

/**
 * Caller passes as this desktop sees them, for tests/relay-caller-*.
 *
 * The same token format as a line pass (relay-pass-line-kit.ts), with
 * role 'caller': a signed-in device reaching ANOTHER machine of its account at
 * a standalone relay node. Signatures are never checked here; the node checks
 * them.
 */

export { DEVICE, NODE, ORIGIN, REGISTRY_NOW, TTL, USERNAME, tokenOf }

/** The machine this desktop calls: another desktop of the same account. */
export const TARGET = '5d1c2b3a-4f5e-4a6b-9c7d-8e9f0a1b2c3d'
export const OTHER_NODE = 'tyo-1'
export const OTHER_ORIGIN = 'https://edge-tyo.example.net'

export const callerPassClaims = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  sub: USERNAME,
  dev: DEVICE,
  dn: 'Solis',
  scope: 'relay',
  aud: `relay:${NODE}`,
  role: 'caller',
  mach: [DEVICE, TARGET],
  sid: randomUUID(),
  iat: REGISTRY_NOW,
  exp: REGISTRY_NOW + TTL,
  jti: randomUUID(),
  kid: 'reg-test',
  ...over
})

/** The registry's 201 for { node, role: 'caller' } (registry/src/v2-relay-pass-route.ts). */
export const callerPassBody = (claims: Record<string, unknown> = callerPassClaims(), over: Record<string, unknown> = {}): Record<string, unknown> => ({
  pass: tokenOf(claims),
  exp: claims.exp,
  node: claims.aud === `relay:${OTHER_NODE}` ? OTHER_NODE : NODE,
  role: 'caller',
  origin: claims.aud === `relay:${OTHER_NODE}` ? OTHER_ORIGIN : ORIGIN,
  ...over
})

/** One row of GET /v2/me/desktops, with the nodes the registry says that machine holds a line at. */
export const desktopRow = (id: string, nodes?: unknown): Record<string, unknown> => ({
  id,
  name: 'Studio',
  online: true,
  ...(nodes === undefined ? {} : { nodes })
})
