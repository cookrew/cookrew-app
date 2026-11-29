import { describe, expect, it } from 'vitest'
import {
  CALLER_PASS_PATH,
  CALLER_REUSE_UNTIL,
  NOT_OFFERED_MS,
  REFUSED_MS,
  RETRY_MIN_MS,
  UNAUTHENTICATED_MS,
  createCallerPasses,
  readCallerPass,
  type CallerIdentity
} from '../src/main/relay-caller-pass'
import type { PassAsk } from '../src/main/relay-pass-line-cache'
import { answer, manualTime, settle } from './support/relay-pass-line-kit'
import { DEVICE, NODE, ORIGIN, OTHER_NODE, REGISTRY_NOW, TARGET, TTL, USERNAME, callerPassBody, callerPassClaims, tokenOf } from './support/relay-caller-kit'

/**
 * THE CALLER PASS: what this desktop carries to a relay node to reach another
 * machine of its account, in place of the account session.
 *
 * Asked of the account's own registry through a function that answers a
 * Response (never the session), held per node, reused until 80% of its life,
 * one ask per node however many wait, and every refusal waits before the next.
 */

const ME: CallerIdentity = { username: USERNAME, deviceId: DEVICE }
const LOCAL = Date.parse('2026-11-29T03:00:00Z')

type Reply = () => Response | Promise<Response> | 'offline' | 'throw'

const harness = (replies: Reply[], identity: () => CallerIdentity | null = () => ME) => {
  const time = manualTime(LOCAL)
  const asked: RequestInit[] = []
  const logs: string[] = []
  let at = 0
  const ask: PassAsk = async (init) => {
    asked.push(init)
    const next = replies[Math.min(at, replies.length - 1)]
    at += 1
    const out = await next()
    if (out === 'throw') throw new TypeError('fetch failed')
    return out === 'offline' ? { ok: false, reason: 'offline' } : { ok: true, response: out }
  }
  const passes = createCallerPasses({ ask, identity, now: time.now, random: () => 1, log: (m) => logs.push(m) })
  return { passes, time, asked, logs }
}

const minted = (over: Record<string, unknown> = {}, body: Record<string, unknown> = {}): Reply => {
  const claims = callerPassClaims(over)
  return () => answer(201, callerPassBody(claims, body))
}

describe('readCallerPass: a 201 is believed only as a caller pass for this node, account and device', () => {
  const want = { node: NODE, identity: ME }

  it('takes a caller pass and times it from its arrival, by its own lifetime', () => {
    const claims = callerPassClaims()
    const read = readCallerPass(callerPassBody(claims), want, LOCAL)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.pass).toMatchObject({ token: tokenOf(claims), origin: ORIGIN, node: NODE, jti: claims.jti, lifetimeMs: TTL, machines: [DEVICE, TARGET] })
    expect(read.pass.reuseUntil).toBe(LOCAL + TTL * CALLER_REUSE_UNTIL)
    expect(read.pass.expiresAt).toBe(LOCAL + TTL)
  })

  it.each([
    ['a line pass', callerPassBody(callerPassClaims(), { role: 'line' }), 'role'],
    ['a line pass in the claims', callerPassBody(callerPassClaims({ role: 'line' })), 'role'],
    ['another node', callerPassBody(callerPassClaims(), { node: OTHER_NODE }), 'node'],
    ['another audience', callerPassBody(callerPassClaims({ aud: `relay:${OTHER_NODE}` }), { node: NODE, origin: ORIGIN }), 'audience'],
    ['a session token (scope is not relay)', callerPassBody(callerPassClaims({ scope: 'session' })), 'scope'],
    ['another account', callerPassBody(callerPassClaims({ sub: 'mallory' })), 'account'],
    ['another device', callerPassBody(callerPassClaims({ dev: TARGET })), 'device'],
    ['no machine list', callerPassBody(callerPassClaims({ mach: 'all' })), 'machines'],
    ['an exp that is not the claims', callerPassBody(callerPassClaims(), { exp: REGISTRY_NOW + 1 }), 'exp'],
    ['a lifetime of a few seconds', callerPassBody(callerPassClaims({ exp: REGISTRY_NOW + 5_000 })), 'lifetime'],
    ['a plain-http origin', callerPassBody(callerPassClaims(), { origin: 'http://edge-hk.example.net' }), 'origin'],
    ['an origin with a path', callerPassBody(callerPassClaims(), { origin: `${ORIGIN}/x` }), 'origin'],
    ['no origin', callerPassBody(callerPassClaims(), { origin: null }), 'origin'],
    ['a token that is not one', callerPassBody(callerPassClaims(), { pass: 'not.a.token.at.all' }), 'claims']
  ])('refuses %s', (_name, body, reason) => {
    expect(readCallerPass(body, want, LOCAL)).toEqual({ ok: false, reason })
  })

  it('refuses something that is not an object', () => {
    expect(readCallerPass(null, want, LOCAL)).toEqual({ ok: false, reason: 'shape' })
    expect(readCallerPass([], want, LOCAL)).toEqual({ ok: false, reason: 'shape' })
  })
})

describe('createCallerPasses: one pass per node, minted on demand', () => {
  it('asks the registry for a caller pass for that node, with redirects refused', async () => {
    const { passes, asked } = harness([minted()])
    const pass = await passes.pass(NODE)
    expect(pass?.node).toBe(NODE)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(JSON.parse(String(asked[0].body))).toEqual({ node: NODE, role: 'caller' })
    expect(CALLER_PASS_PATH).toBe('/v2/me/relay-pass')
  })

  it('reuses the pass until 80% of its life, then mints another', async () => {
    const { passes, asked, time } = harness([minted(), minted()])
    const first = await passes.pass(NODE)
    time.advance(TTL * 0.79)
    expect((await passes.pass(NODE))?.jti).toBe(first?.jti)
    expect(asked).toHaveLength(1)
    time.advance(TTL * 0.02)
    const second = await passes.pass(NODE)
    expect(asked).toHaveLength(2)
    expect(second?.jti).not.toBe(first?.jti)
  })

  it('asks once however many wait on the same node', async () => {
    let release: (r: Response) => void = () => undefined
    const gate = new Promise<Response>((resolve) => (release = resolve))
    const { passes, asked } = harness([() => gate])
    const waiting = [passes.pass(NODE), passes.pass(NODE), passes.pass(NODE)]
    await settle()
    expect(asked).toHaveLength(1)
    release(answer(201, callerPassBody(callerPassClaims())))
    const got = await Promise.all(waiting)
    expect(new Set(got.map((p) => p?.jti)).size).toBe(1)
    expect(got[0]).not.toBeNull()
  })

  it('holds a pass per node: another node is its own ask', async () => {
    const { passes, asked } = harness([minted(), minted({ aud: `relay:${OTHER_NODE}` })])
    expect((await passes.pass(NODE))?.node).toBe(NODE)
    expect((await passes.pass(OTHER_NODE))?.node).toBe(OTHER_NODE)
    expect(asked).toHaveLength(2)
  })

  it('lets a pass go when the node refused it (401): the next ask mints', async () => {
    const { passes, asked } = harness([minted(), minted()])
    const first = await passes.pass(NODE)
    passes.drop(NODE, first?.jti ?? '')
    const second = await passes.pass(NODE)
    expect(asked).toHaveLength(2)
    expect(second?.jti).not.toBe(first?.jti)
  })

  it('does not let go of a newer pass for an older one refused', async () => {
    const { passes, asked } = harness([minted()])
    const held = await passes.pass(NODE)
    passes.drop(NODE, 'some-older-jti')
    expect((await passes.pass(NODE))?.jti).toBe(held?.jti)
    expect(asked).toHaveLength(1)
  })

  it('starts from nothing under another identity, and asks nothing with none', async () => {
    let who: CallerIdentity | null = ME
    const { passes, asked } = harness([minted(), minted({ sub: 'other', dev: TARGET })], () => who)
    await passes.pass(NODE)
    who = null
    expect(await passes.pass(NODE)).toBeNull()
    expect(asked).toHaveLength(1)
    who = { username: 'other', deviceId: TARGET }
    expect((await passes.pass(NODE))?.jti).toBeDefined()
    expect(asked).toHaveLength(2)
  })

  it('never names the pass in what it logs', async () => {
    const claims = callerPassClaims()
    const { passes, logs } = harness([() => answer(201, callerPassBody(claims, { role: 'line' }))])
    expect(await passes.pass(NODE)).toBeNull()
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.join('\n')).not.toContain(tokenOf(claims))
    expect(logs.join('\n')).not.toContain(String(claims.jti))
  })
})

describe('createCallerPasses: every refusal waits', () => {
  it('takes a 429 retry-after at its word', async () => {
    const { passes, asked, time } = harness([() => answer(429, { error: 'slow_down' }, { 'retry-after': '20' }), minted()])
    expect(await passes.pass(NODE)).toBeNull()
    expect(passes.status(NODE).blockedForMs).toBe(20_000)
    expect(await passes.pass(NODE)).toBeNull()
    expect(asked).toHaveLength(1)
    time.advance(20_000)
    expect(await passes.pass(NODE)).not.toBeNull()
    expect(asked).toHaveLength(2)
  })

  it('backs off a 5xx, longer each time, and starts over after a pass', async () => {
    const { passes, asked, time } = harness([() => answer(502, {}), () => answer(500, {}), minted(), () => answer(503, {})])
    await passes.pass(NODE)
    expect(passes.status(NODE).blockedForMs).toBe(RETRY_MIN_MS)
    time.advance(RETRY_MIN_MS)
    await passes.pass(NODE)
    expect(passes.status(NODE).blockedForMs).toBe(RETRY_MIN_MS * 2)
    time.advance(RETRY_MIN_MS * 2)
    const held = await passes.pass(NODE)
    expect(held).not.toBeNull()
    passes.drop(NODE, held?.jti ?? '')
    await passes.pass(NODE)
    expect(passes.status(NODE).blockedForMs).toBe(RETRY_MIN_MS)
    expect(asked).toHaveLength(4)
  })

  it('backs off no network and a thrown ask', async () => {
    const { passes, time } = harness([() => 'offline', () => 'throw'])
    expect(await passes.pass(NODE)).toBeNull()
    expect(passes.status(NODE).blockedForMs).toBe(RETRY_MIN_MS)
    time.advance(RETRY_MIN_MS)
    expect(await passes.pass(NODE)).toBeNull()
    expect(passes.status(NODE).blockedForMs).toBe(RETRY_MIN_MS * 2)
  })

  it.each([
    [404, NOT_OFFERED_MS],
    [403, REFUSED_MS],
    [400, REFUSED_MS],
    [401, UNAUTHENTICATED_MS]
  ])('waits after a %i for as long as it deserves', async (status, wait) => {
    const { passes } = harness([() => answer(status, { error: 'no' })])
    expect(await passes.pass(NODE)).toBeNull()
    expect(passes.status(NODE).blockedForMs).toBe(wait)
  })

  it('a refusal for one node does not stop another', async () => {
    const { passes, asked } = harness([() => answer(404, {}), minted({ aud: `relay:${OTHER_NODE}` })])
    expect(await passes.pass(NODE)).toBeNull()
    expect(await passes.pass(OTHER_NODE)).not.toBeNull()
    expect(asked).toHaveLength(2)
  })

  it('refuses to ask for a node id that is not one', async () => {
    const { passes, asked } = harness([minted()])
    expect(await passes.pass('Not A Node/..')).toBeNull()
    expect(asked).toHaveLength(0)
  })
})
