import { randomUUID } from 'node:crypto'

/**
 * Passes as the desktop sees them, for tests/relay-pass-line-*.
 *
 * The desktop never checks a pass's signature (the relay does, against the
 * registry's key); it reads the claims only to time the pass and to refuse one
 * that is plainly not a line pass for this node and this device. So a pass
 * here is the registry's token format with a signature nobody checks.
 */

export const NODE = 'hk-1'
export const USERNAME = 'solis'
export const DEVICE = '0f0e0d0c-0b0a-4909-8807-060504030201'
export const PHONE = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d'
/** The registry's clock, deliberately hours away from any desktop clock a test uses. */
export const REGISTRY_NOW = Date.parse('2026-11-28T09:00:00Z')
export const TTL = 10 * 60_000
/** The address the registry's allow-list names for NODE (`hk-1=https://…`): any https origin, not a pattern of the id. */
export const ORIGIN = 'https://edge-hk.example.net'

export const linePassClaims = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  sub: USERNAME,
  dev: DEVICE,
  dn: 'Solis',
  scope: 'relay',
  aud: `relay:${NODE}`,
  role: 'line',
  mach: [DEVICE],
  sid: randomUUID(),
  iat: REGISTRY_NOW,
  exp: REGISTRY_NOW + TTL,
  jti: randomUUID(),
  kid: 'reg-test',
  ...over
})

export const tokenOf = (claims: Record<string, unknown>): string =>
  `${Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')}.c2lnbmF0dXJl`

/** The 201 the registry answers (registry/src/v2-relay-pass-route.ts), with the node's configured origin. */
export const passBody = (claims: Record<string, unknown> = linePassClaims(), over: Record<string, unknown> = {}): Record<string, unknown> => ({
  pass: tokenOf(claims),
  exp: claims.exp,
  node: NODE,
  role: 'line',
  origin: ORIGIN,
  ...over
})

export const answer = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })

/** A clock and a timer queue a test drives by hand. */
export interface ManualTime {
  now: () => number
  schedule: (fn: () => void, ms: number) => () => void
  advance: (ms: number) => void
  set: (at: number) => void
  pending: () => number
}

export const manualTime = (start: number): ManualTime => {
  let at = start
  let timers: { due: number; fn: () => void; id: number }[] = []
  let next = 0
  const runDue = (): void => {
    for (;;) {
      const ready = timers.filter((t) => t.due <= at).sort((a, b) => a.due - b.due)[0]
      if (ready === undefined) return
      timers = timers.filter((t) => t !== ready)
      ready.fn()
    }
  }
  return {
    now: () => at,
    schedule: (fn, ms) => {
      const id = ++next
      timers = [...timers, { due: at + ms, fn, id }]
      return () => {
        timers = timers.filter((t) => t.id !== id)
      }
    },
    advance: (ms) => {
      const end = at + ms
      for (;;) {
        const soonest = timers.filter((t) => t.due <= end).sort((a, b) => a.due - b.due)[0]
        if (soonest === undefined) break
        at = Math.max(at, soonest.due)
        runDue()
      }
      at = end
      runDue()
    },
    set: (value) => {
      at = value
      runDue()
    },
    pending: () => timers.length
  }
}

/** Let promise callbacks run. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
}
