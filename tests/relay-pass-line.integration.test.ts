import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createCanvasRelay as createRelayCanvas, type CanvasRelay as RelayCanvas } from '../relay/src/canvas'
import { createPassGate } from '../relay/src/gate-pass'
import type { CanvasGate } from '../relay/src/gate'
import { publicHandler } from '../relay/src/http-routes'
import { createKeyRing, type KeyRing } from '../relay/src/keys'
import { PASS_SKEW_MS, type PassVerdict } from '../relay/src/pass'
import { RELAY_FEED_PATH } from '../registry/src/v2-relay-pass'
import { createCanvasRelay, type CanvasRelay } from '../src/main/canvas-relay'
import { loopbackDialer, RELAY_MARKER } from '../src/main/canvas-bridge'
import { relayLineHeaders } from '../src/main/seal-proof'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { LINE_PASS_PATH, RENEW_AT, ROTATE_AT, createRelayPassCache, type PassAsk } from '../src/main/relay-pass-line-cache'
import { createRelayPassLine, type RelayPassLine } from '../src/main/relay-pass-line'
import { claimsOf, relayPassWorld, type RelayPassWorld, type Signed } from './registry-relay-pass-world'

/**
 * THE SECOND LINE, END TO END: a real registry minting passes, the standalone
 * relay's own gate, key ring and canvas behind its production request handler,
 * and the desktop's shipping line (canvas-link + canvas-bridge, assembled by
 * canvas-relay.ts) held on those passes — beside the original line at the
 * registry, which is held on the account session exactly as before.
 *
 * Only the relay's TLS is left out (it listens on loopback http): the desktop
 * is told so by name (allowLoopbackOrigin), which the app's boot never does.
 *
 * The line's pass is renewed IN PLACE on the relay's own route, and the
 * redial it falls back to is proved against the same relay with that route
 * taken away (`oldRelay`), which is how a relay from before it answers.
 */

const NODE = 'hk-1'
const TICK = 20
const RECHECK = 25
const TTL = 10 * 60_000

interface Up {
  readonly origin: string
  readonly port: number
  readonly close: () => Promise<void>
}

const listen = async (server: Server): Promise<Up> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}

const until = async (what: string, check: () => boolean, ms = 8_000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** The Mac's companion: an echo, and one stream that never ends by itself. */
const companion = (): Server =>
  createServer((request, response) => {
    if ((request.url ?? '').startsWith('/~seal/stream')) {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: open\n\n')
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        path: request.url,
        relayed: request.headers[RELAY_MARKER] ?? null,
        session: request.headers[RELAY_SESSION_HEADER] ?? null,
        authorization: request.headers.authorization ?? null
      })
    )
  })

/** One call to a machine through a relay, the way a phone makes it. */
const call = (
  origin: string,
  path: string,
  session: string
): Promise<{ status: number; body: string; ended: Promise<void>; response: IncomingMessage }> =>
  new Promise((resolve, reject) => {
    const request = httpRequest(`${origin}${path}`, { headers: { [RELAY_SESSION_HEADER]: session } }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      const ended = new Promise<void>((done) => {
        response.on('end', () => done())
        response.on('close', () => done())
        response.on('aborted', () => done())
      })
      response.on('data', (text: string) => (body += text))
      if (response.headers['content-type']?.includes('event-stream')) {
        resolve({ status: response.statusCode ?? 0, body, ended, response })
        return
      }
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body, ended, response }))
    })
    request.on('error', reject)
    request.end()
  })

let world: RelayPassWorld
let me: Signed
let phone: Signed
let keys: KeyRing
let relay: RelayCanvas
let relayUp: Up
let mac: Up
let oregon: CanvasRelay
let second: RelayPassLine
/** Every `Authorization` the standalone relay was sent, and every pass verdict it reached. */
const seenAuth: (string | undefined)[] = []
const seenSession: (string | undefined)[] = []
const verdicts: { role: string; verdict: PassVerdict }[] = []
/** Every request the relay was sent, with a renewal's body (it is small and test-only). */
const requests: { method: string; path: string; authorization: string | undefined; body: string }[] = []
let registryAnswers = true
/** The relay as it was before renewals: no route for them, so a 404. */
let oldRelay = false
/** When the line's pass in force after the in-place renewal arrived, by the registry's clock. */
let renewedOnto = 0

const downlinks = (): number => requests.filter((r) => r.method === 'GET' && r.path.startsWith('/v2/canvas/link/')).length
const renewalsAsked = (): typeof requests => requests.filter((r) => r.method === 'POST' && r.path.endsWith('/pass'))
const settleFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The relay reads its keys and revocations again, as its poll would after the clock moved. */
const moveClock = async (to: number): Promise<void> => {
  world.clock = to
  expect(await keys.refresh()).toBe(true)
}

const lineVerdicts = (): PassVerdict[] => verdicts.filter((v) => v.role === 'line').map((v) => v.verdict)

beforeAll(async () => {
  world = await relayPassWorld({ relay: { nodes: [NODE, 'fra-1'], feedCacheMs: 0 } })
  me = await world.account('lineone')
  phone = world.device('lineone', 'phone')

  keys = createKeyRing({ pinned: [], keysUrl: `${world.origin}${RELAY_FEED_PATH}`, pollMs: 3_600_000, requireFeed: true, now: () => world.clock })
  expect(await keys.refresh()).toBe(true)
  const gate = createPassGate({
    keys,
    nodeId: NODE,
    consoleOrigin: null,
    now: () => world.clock,
    onVerdict: (role, verdict) => verdicts.push({ role, verdict })
  })
  // The canvas reads `renewLine` on every request, so it can be taken away mid-run.
  const relayGate: CanvasGate = {
    ...gate,
    get renewLine() {
      return oldRelay ? undefined : gate.renewLine
    }
  }
  // The standalone relay's default: it carries sealed sessions only.
  relay = createRelayCanvas({ gate: relayGate, sealedOnly: true, recheckMs: RECHECK })
  const handler = publicHandler({ relay, version: 'pass-line-test', log: () => undefined, turn: null })
  relayUp = await listen(
    createServer((request, response) => {
      seenAuth.push(request.headers.authorization)
      seenSession.push(request.headers[RELAY_SESSION_HEADER] as string | undefined)
      const seen = { method: request.method ?? '', path: request.url ?? '', authorization: request.headers.authorization, body: '' }
      requests.push(seen)
      if (seen.path.endsWith('/pass')) request.on('data', (chunk: Buffer) => (seen.body += chunk.toString('utf8')))
      handler(request, response)
    })
  )
  mac = await listen(companion())

  // THE ORIGINAL LINE, exactly as index.ts builds it: the registry, the account session.
  oregon = createCanvasRelay({
    origin: () => world.origin,
    credential: () => ({ token: me.token, deviceId: me.deviceId }),
    dial: loopbackDialer(mac.port, undefined, relayLineHeaders())
  })
  oregon.start()

  // THE SECOND LINE. The registry is asked the way Accounts.authedResponse asks it.
  /**
   * THE NODE'S ORIGIN, AS THE REGISTRY WILL NAME IT. The registry answers each
   * pass with its allow-list's origin for the node (`hk-1=https://…`); this
   * relay listens on plain-http loopback, which that allow-list rightly
   * refuses, so the one field is set here, on the registry's own 201, to where
   * this relay is. Everything else in the answer is the registry's.
   */
  const withRelayOrigin = async (response: Response): Promise<Response> => {
    if (response.status !== 201) return response
    const body = (await response.json()) as Record<string, unknown>
    return new Response(JSON.stringify({ ...body, origin: relayUp.origin }), { status: 201, headers: { 'content-type': 'application/json' } })
  }
  const ask: PassAsk = async (init) => {
    if (!registryAnswers) return { ok: false, reason: 'offline' }
    try {
      const response = await fetch(`${world.origin}${LINE_PASS_PATH}`, {
        ...init,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${me.token}` }
      })
      return { ok: true, response: await withRelayOrigin(response) }
    } catch {
      return { ok: false, reason: 'offline' }
    }
  }
  const identity = () => ({ username: me.username, deviceId: me.deviceId })
  second = createRelayPassLine({
    node: NODE,
    cache: createRelayPassCache({ node: NODE, ask, identity, now: () => world.clock, allowLoopbackOrigin: true }),
    identity,
    enabled: () => true,
    build: (origin, credential) =>
      createCanvasRelay({ origin, credential, dial: loopbackDialer(mac.port, undefined, relayLineHeaders()) }),
    now: () => world.clock,
    tickMs: TICK
  })
  second.start()
  await until('both lines held', () => oregon.link.held() && second.held())
}, 30_000)

afterAll(async () => {
  second?.stop()
  oregon?.stop()
  relay?.stop()
  await relayUp?.close()
  await mac?.close()
  await world?.close()
})

const callerPass = async (): Promise<string> => {
  const out = await world.post(phone.token, { node: NODE, role: 'caller' })
  expect(out.status, JSON.stringify(out.body)).toBe(201)
  return out.body.pass as string
}

describe('the second line beside the first', () => {
  it('holds a line at the standalone relay and keeps the registry line it already had', () => {
    expect(oregon.link.held()).toBe(true)
    expect(second.held()).toBe(true)
    expect(relay.live(me.username, me.deviceId)).toBe(true)
    expect(second.status().name).toBe(`@${me.username}/desktop/${me.deviceId}`)
    // Dialled where the registry's answer said, and every request to the relay went there.
    expect(second.status().origin).toBe(relayUp.origin)
  })

  it('carries only a line pass for this node to the relay, never the account session', async () => {
    // `held` is the downlink's `ready`; the uplink is opened just after it, so wait for both halves to arrive.
    await until('both halves of the line at the relay', () => seenAuth.length >= 2)
    for (const header of seenAuth) {
      expect(header).toBeDefined()
      expect(header).not.toContain(me.token)
      const claims = claimsOf(String(header).replace(/^Bearer /, ''))
      expect(claims).toMatchObject({ scope: 'relay', aud: `relay:${NODE}`, role: 'line', sub: me.username, dev: me.deviceId })
    }
    expect(seenSession.every((value) => value === undefined)).toBe(true)
    expect(lineVerdicts().every((v) => v.ok)).toBe(true)
  })

  it('takes a phone’s sealed call down the second line to the Mac, and refuses the plain API there', async () => {
    const pass = await callerPass()
    const sealed = await call(relayUp.origin, `/api/m/${me.deviceId}/~seal/hello`, pass)
    expect(sealed.status).toBe(200)
    const echoed = JSON.parse(sealed.body) as Record<string, unknown>
    expect(echoed).toMatchObject({ path: '/~seal/hello', relayed: '1' })
    // The caller's relay pass is the relay's to read, and never reaches the machine.
    expect(echoed.session).toBeNull()
    const plain = await call(relayUp.origin, `/api/m/${me.deviceId}/api/health`, pass)
    expect(plain.status).toBe(403)
  })

  it('renews IN PLACE with a stream riding: the same line, the stream still open, and only line passes on the wire', async () => {
    const pass = await callerPass()
    const stream = await call(relayUp.origin, `/api/m/${me.deviceId}/~seal/stream`, pass)
    expect(stream.status).toBe(200)
    let ended = false
    void stream.ended.then(() => (ended = true))
    const dialled = downlinks()
    const start = world.clock
    renewedOnto = start + TTL * RENEW_AT + 1_000
    await moveClock(renewedOnto)
    await until('a renewal in place', () => second.status().renewals >= 1)
    expect(relay.stats().renewed).toBe(1)
    expect(second.status()).toMatchObject({ rotations: 0, held: true })
    // No new downlink: the line was never let go of, and the stream riding it is still open.
    expect(downlinks()).toBe(dialled)
    await settleFor(TICK * 5)
    expect(ended).toBe(false)
    // What crossed: the pass the line stood on as Bearer, the next one in the body. Never the session.
    const asked = renewalsAsked()
    expect(asked).toHaveLength(1)
    const bearer = String(asked[0].authorization).replace(/^Bearer /, '')
    const next = (JSON.parse(asked[0].body) as { pass: string }).pass
    expect(asked[0].path).toBe(`/v2/canvas/link/${me.deviceId}/pass`)
    for (const token of [bearer, next]) {
      expect(token).not.toContain(me.token)
      expect(claimsOf(token)).toMatchObject({ scope: 'relay', aud: `relay:${NODE}`, role: 'line', sub: me.username, dev: me.deviceId })
    }
    expect(claimsOf(next).sid).toBe(claimsOf(bearer).sid)
    expect(Number(claimsOf(next).exp)).toBeGreaterThan(Number(claimsOf(bearer).exp))
    // The stream's own caller pass would run out below; it is the line that is on trial.
    stream.response.destroy()
    // Past the first pass's end and the relay's skew, its own sweep keeps the line: it stands on the new pass.
    await moveClock(start + TTL + PASS_SKEW_MS + 5_000)
    await settleFor(RECHECK * 8)
    expect(relay.recheck()).toBe(0)
    expect(second.held()).toBe(true)
    expect(relay.live(me.username, me.deviceId)).toBe(true)
    expect(downlinks()).toBe(dialled)
    const after = await call(relayUp.origin, `/api/m/${me.deviceId}/~seal/hello`, await callerPass())
    expect(after.status).toBe(200)
    expect(oregon.link.held()).toBe(true)
  })

  it('against a relay that cannot renew (404) it falls back to the redial: a stream holds it off until the last safe moment, and is then cut', async () => {
    oldRelay = true
    try {
      const pass = await callerPass()
      const stream = await call(relayUp.origin, `/api/m/${me.deviceId}/~seal/stream`, pass)
      expect(stream.status).toBe(200)
      let ended = false
      void stream.ended.then(() => (ended = true))
      const rotations = second.status().rotations
      const asked = renewalsAsked().length
      // The renewal moment of the pass the line now stands on: asked, answered as unknown, and not asked again.
      await moveClock(renewedOnto + TTL * RENEW_AT + 1_000)
      await until('the renewal the old relay cannot answer', () => renewalsAsked().length === asked + 1 && second.status().renewal === 'not_offered')
      await settleFor(TICK * 10)
      expect(renewalsAsked()).toHaveLength(asked + 1)
      expect(second.status().rotations).toBe(rotations)
      expect(ended).toBe(false)
      // At the last safe moment it is redialled, and the stream goes with the old line.
      await moveClock(renewedOnto + TTL * ROTATE_AT + 1_000)
      await until('the forced redial', () => second.status().rotations > rotations && second.held())
      await until('the stream to end', () => ended)
      expect(relay.stats().renewed).toBe(1)
      expect(oregon.link.held()).toBe(true)
    } finally {
      oldRelay = false
    }
  })

  it('fails closed when no pass can be had: the relay ends the line, nothing redials on a dead pass, and the registry line still carries', async () => {
    registryAnswers = false
    const heldOn = world.clock
    // Past the pass's exp and the relay's own skew: its recheck ends the line.
    await moveClock(heldOn + 10 * 60_000 + PASS_SKEW_MS + 5_000)
    await until('the relay to end the second line', () => !second.held() && !relay.live(me.username, me.deviceId))
    const verdictsAtCut = lineVerdicts().length
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    // No dial on a pass the desktop already knows is spent.
    expect(lineVerdicts().slice(verdictsAtCut).filter((v) => !v.ok)).toEqual([])
    expect(second.held()).toBe(false)

    // A phone told to use the second line finds no line there; the registry's path still answers.
    const pass = await callerPass()
    const there = await call(relayUp.origin, `/api/m/${me.deviceId}/~seal/hello`, pass)
    expect(there.status).toBe(503)
    expect(oregon.link.held()).toBe(true)
    const fallback = await call(world.origin, `/api/m/${me.deviceId}/~seal/hello`, phone.token)
    expect(fallback.status).toBe(200)
    expect(JSON.parse(fallback.body)).toMatchObject({ path: '/~seal/hello', relayed: '1' })

    // And when the registry answers again, the second line comes back by itself.
    registryAnswers = true
    await moveClock(world.clock + 10 * 60_000)
    await until('the second line back', () => second.held())
    expect(relay.live(me.username, me.deviceId)).toBe(true)
  }, 20_000)

  it('takes the second line down on stop, and the registry line stays', async () => {
    second.stop()
    await until('the relay to see the line go', () => !relay.live(me.username, me.deviceId))
    expect(oregon.link.held()).toBe(true)
  })
})
