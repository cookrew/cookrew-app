/**
 * What the caller-pass and node-routing tests share: a caller pass shaped as
 * the registry signs one (registry/src/v2-relay-pass.ts · relayPassClaims),
 * and its 201 answer. The signature is never checked on this side.
 */

export const NODE = 'hkg-1'
export const NODE_ORIGIN = 'https://relay-hkg.cookrew.dev'
export const PASS_LIFE_MS = 10 * 60_000

const b64url = (text: string): string => Buffer.from(text, 'utf8').toString('base64url')
let minted = 0

export function claimsToken(claims: Record<string, unknown>): string {
  return `${b64url(JSON.stringify(claims))}.${b64url('signature')}`
}

export function callerPass(at: number, over: Record<string, unknown> = {}, node = NODE): { pass: string; exp: number } {
  minted += 1
  const claims = { sub: 'owner', dev: 'page-1', scope: 'relay', aud: `relay:${node}`, role: 'caller', mach: [], sid: 's1', iat: at, exp: at + PASS_LIFE_MS, jti: `j${minted}`, ...over }
  return { pass: claimsToken(claims), exp: claims.exp as number }
}

export function passAnswer(at: number, body: Record<string, unknown> = {}, node = NODE, origin = NODE_ORIGIN): Response {
  const { pass, exp } = callerPass(at, {}, node)
  return new Response(JSON.stringify({ pass, exp, node, role: 'caller', origin, ...body }), { status: 201, headers: { 'content-type': 'application/json' } })
}
