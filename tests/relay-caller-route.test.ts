import { describe, expect, it } from 'vitest'
import { createCallerPasses } from '../src/main/relay-caller-pass'
import type { RelayNodeRef } from '../src/main/relay-caller-nodes'
import { NODE_ANSWER_MS, NODE_UNHEALTHY_MS, createCallerRoute, isSealRoute } from '../src/main/relay-caller-route'
import type { PassAsk } from '../src/main/relay-pass-line-cache'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { answer, manualTime, settle } from './support/relay-pass-line-kit'
import { DEVICE, NODE, ORIGIN, OTHER_NODE, OTHER_ORIGIN, TARGET, USERNAME, callerPassBody, callerPassClaims, tokenOf } from './support/relay-caller-kit'

/**
 * A SEALED CALL TO ANOTHER MACHINE GOES FIRST THROUGH THE RELAY NODE IT HOLDS A
 * LINE AT, carrying a caller pass and nothing of the account session. Whatever
 * keeps the node from carrying it (no network, a refused pass after one fresh
 * one, 403, 503, any 5xx, no answer in time) is null: the caller goes through
 * the registry relay exactly as before, and the node is passed over for that
 * machine for a minute.
 */

const LOCAL = Date.parse('2026-11-29T03:00:00Z')
const HK: RelayNodeRef = { id: NODE, origin: ORIGIN }
const TYO: RelayNodeRef = { id: OTHER_NODE, origin: OTHER_ORIGIN }
const SECOND = '7e6d5c4b-3a29-4817-a6f5-e4d3c2b1a090'

interface Sent {
  url: string
  init: RequestInit
  headers: Headers
}

type NodeReply = (sent: Sent) => Response | Promise<Response> | 'throw' | 'hang'

const world = (options: { nodes?: Record<string, readonly RelayNodeRef[]>; replies?: NodeReply[]; passes?: (() => Response)[] } = {}) => {
  const time = manualTime(LOCAL)
  const sent: Sent[] = []
  const passAsks: RequestInit[] = []
  const directoryAsks: string[] = []
  const logs: string[] = []
  const replies = options.replies ?? [() => answer(200, { ok: true })]
  const mints = options.passes ?? [() => answer(201, callerPassBody(callerPassClaims()))]
  let replied = 0
  let minted = 0
  const ask: PassAsk = async (init) => {
    passAsks.push(init)
    const next = mints[Math.min(minted, mints.length - 1)]
    minted += 1
    return { ok: true, response: next() }
  }
  const passes = createCallerPasses({ ask, identity: () => ({ username: USERNAME, deviceId: DEVICE }), now: time.now, random: () => 1 })
  const nodes = options.nodes ?? { [TARGET]: [HK] }
  const route = createCallerRoute({
    passes,
    nodes: {
      nodesFor: async (id) => {
        directoryAsks.push(id)
        return nodes[id] ?? []
      }
    },
    http: (url, init = {}) => {
      const one: Sent = { url, init, headers: new Headers(init.headers) }
      sent.push(one)
      const next = replies[Math.min(replied, replies.length - 1)]
      replied += 1
      return new Promise<Response>((resolve, reject) => {
        const signal = init.signal
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'))
        void Promise.resolve(next(one)).then((out) => {
          if (out === 'throw') reject(new TypeError('fetch failed'))
          else if (out !== 'hang') resolve(out)
        })
      })
    },
    now: time.now,
    schedule: time.schedule,
    log: (line) => logs.push(line)
  })
  return { route, time, sent, passAsks, directoryAsks, logs }
}

const SEAL_INIT: RequestInit = { method: 'POST', body: JSON.stringify({ hello: 1 }) }

describe('isSealRoute', () => {
  it('is the sealed session’s own routes, with or without a leading slash, and nothing else', () => {
    expect(isSealRoute('~seal/hello')).toBe(true)
    expect(isSealRoute('/~seal/down?from=3')).toBe(true)
    expect(isSealRoute('api/fleet')).toBe(false)
    expect(isSealRoute('~sealed/x')).toBe(false)
    expect(isSealRoute('~seal/../api/fleet')).toBe(false)
    expect(isSealRoute('~seal%2f..%2fapi')).toBe(false)
  })
})

describe('viaNode: which calls go to a node at all', () => {
  it('leaves every route that is not sealed to the registry, asking nothing', async () => {
    const w = world()
    expect(await w.route.viaNode(TARGET, 'api/fleet', { method: 'GET' })).toBeNull()
    expect(w.sent).toHaveLength(0)
    expect(w.passAsks).toHaveLength(0)
    expect(w.directoryAsks).toHaveLength(0)
  })

  it('leaves a machine that lists no node, or an id that is not one, to the registry', async () => {
    const w = world({ nodes: {} })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(await w.route.viaNode('not-a-machine', '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(0)
    expect(w.passAsks).toHaveLength(0)
  })

  it('leaves a body that cannot be sent twice to the registry', async () => {
    const w = world()
    const stream = new ReadableStream({ start: (c) => c.close() })
    expect(await w.route.viaNode(TARGET, '~seal/up', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)).toBeNull()
    expect(w.sent).toHaveLength(0)
  })

  it('leaves the call to the registry when no pass can be had, and does not pass the node over', async () => {
    const w = world({ passes: [() => answer(404, { error: 'unknown_relay' })] })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(0)
    expect(w.route.unhealthy(TARGET, NODE)).toBe(false)
  })

  it('carries nothing to a node whose pass names another origin than the row', async () => {
    const w = world({ passes: [() => answer(201, callerPassBody(callerPassClaims(), { origin: 'https://elsewhere.example.net' }))] })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(0)
  })

  it('carries nothing for a machine the pass does not name', async () => {
    const w = world({ passes: [() => answer(201, callerPassBody(callerPassClaims({ mach: [DEVICE] })))] })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(0)
  })
})

describe('viaNode: the request a node is sent', () => {
  it('goes to the node’s origin on the relay path, with the caller pass in the relay header and redirects refused', async () => {
    const claims = callerPassClaims()
    const w = world({ passes: [() => answer(201, callerPassBody(claims))] })
    const out = await w.route.viaNode(TARGET, '/~seal/down?from=3', {
      method: 'GET',
      headers: { [RELAY_SESSION_HEADER]: 'caller-invented', authorization: 'Bearer machine-key' },
      redirect: 'manual'
    })
    expect(out?.status).toBe(200)
    expect(w.sent).toHaveLength(1)
    const [one] = w.sent
    expect(one.url).toBe(`${ORIGIN}/api/m/${TARGET}/~seal/down?from=3`)
    expect(one.init.redirect).toBe('error')
    expect(one.init.method).toBe('GET')
    expect(one.headers.get(RELAY_SESSION_HEADER)).toBe(tokenOf(claims))
    // The caller's own credential at the machine crosses unread, as on the registry relay.
    expect(one.headers.get('authorization')).toBe('Bearer machine-key')
  })

  it('sends the body as given, as JSON unless the caller said otherwise', async () => {
    const w = world()
    await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)
    expect(w.sent[0].init.body).toBe(SEAL_INIT.body)
    expect(w.sent[0].headers.get('content-type')).toBe('application/json')
    const bytes = new Uint8Array([1, 2, 3])
    await w.route.viaNode(TARGET, '~seal/up', { method: 'POST', body: bytes, headers: { 'content-type': 'application/octet-stream' } })
    expect(w.sent[1].init.body).toBe(bytes)
    expect(w.sent[1].headers.get('content-type')).toBe('application/octet-stream')
  })

  it('hands back the machine’s own answers as they stand, a 404 included', async () => {
    const w = world({ replies: [() => answer(404, { error: 'no such session' })] })
    const out = await w.route.viaNode(TARGET, '~seal/up', SEAL_INIT)
    expect(out?.status).toBe(404)
    expect(await out?.json()).toEqual({ error: 'no such session' })
    expect(w.route.unhealthy(TARGET, NODE)).toBe(false)
  })

  it('reuses one pass across calls', async () => {
    const w = world()
    await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)
    await w.route.viaNode(TARGET, '~seal/finish', SEAL_INIT)
    expect(w.passAsks).toHaveLength(1)
    expect(w.sent[0].headers.get(RELAY_SESSION_HEADER)).toBe(w.sent[1].headers.get(RELAY_SESSION_HEADER))
  })
})

describe('viaNode: when the node does not carry it', () => {
  it('asks for a fresh pass once on a 401, and sends again on it', async () => {
    const first = callerPassClaims()
    const second = callerPassClaims()
    const w = world({
      passes: [() => answer(201, callerPassBody(first)), () => answer(201, callerPassBody(second))],
      replies: [() => answer(401, { error: 'unauthenticated' }), () => answer(200, { ok: true })]
    })
    const out = await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)
    expect(out?.status).toBe(200)
    expect(w.passAsks).toHaveLength(2)
    expect(w.sent.map((s) => s.headers.get(RELAY_SESSION_HEADER))).toEqual([tokenOf(first), tokenOf(second)])
    expect(w.route.unhealthy(TARGET, NODE)).toBe(false)
  })

  it('gives up after one fresh pass is refused too', async () => {
    const w = world({
      passes: [() => answer(201, callerPassBody(callerPassClaims())), () => answer(201, callerPassBody(callerPassClaims()))],
      replies: [() => answer(401, { error: 'unauthenticated' })]
    })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(2)
    expect(w.route.unhealthy(TARGET, NODE)).toBe(true)
  })

  it('gives up when no fresh pass can be had after a 401', async () => {
    const w = world({
      passes: [() => answer(201, callerPassBody(callerPassClaims())), () => answer(429, {}, { 'retry-after': '30' })],
      replies: [() => answer(401, { error: 'unauthenticated' })]
    })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(1)
    expect(w.route.unhealthy(TARGET, NODE)).toBe(true)
  })

  it.each([403, 500, 502, 503, 504])('passes the node over after a %i', async (status) => {
    const w = world({ replies: [() => answer(status, { error: 'no_link' })] })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.route.unhealthy(TARGET, NODE)).toBe(true)
  })

  it('passes the node over when it cannot be reached, or refuses to answer without a redirect', async () => {
    const w = world({ replies: [() => 'throw'] })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.route.unhealthy(TARGET, NODE)).toBe(true)
  })

  it('passes the node over when it does not answer in time', async () => {
    const w = world({ replies: [() => 'hang'] })
    const out = w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)
    await settle()
    w.time.advance(NODE_ANSWER_MS)
    expect(await out).toBeNull()
    expect(w.route.unhealthy(TARGET, NODE)).toBe(true)
  })

  it('does not time out an answer that came: a long read stays open', async () => {
    let body: ReadableStreamDefaultController<Uint8Array> | null = null
    const w = world({ replies: [() => new Response(new ReadableStream({ start: (c) => void (body = c) }), { status: 200 })] })
    const out = await w.route.viaNode(TARGET, '~seal/down?from=0', { method: 'GET' })
    w.time.advance(NODE_ANSWER_MS * 4)
    expect(w.sent[0].init.signal?.aborted).toBe(false)
    ;(body as ReadableStreamDefaultController<Uint8Array> | null)?.close()
    expect(out?.status).toBe(200)
  })

  it('a call the caller cancelled is not the node’s fault', async () => {
    const cut = new AbortController()
    const w = world({ replies: [() => 'hang'] })
    const out = w.route.viaNode(TARGET, '~seal/down?from=0', { method: 'GET', signal: cut.signal })
    await settle()
    cut.abort()
    expect(await out).toBeNull()
    expect(w.route.unhealthy(TARGET, NODE)).toBe(false)
  })

  it('goes straight to the registry for a minute, then tries the node again', async () => {
    const w = world({ replies: [() => 'throw', () => answer(200, { ok: true })] })
    await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)
    w.time.advance(NODE_UNHEALTHY_MS - 1)
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect(w.sent).toHaveLength(1)
    w.time.advance(1)
    expect((await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT))?.status).toBe(200)
    expect(w.sent).toHaveLength(2)
  })

  it('passes a node over for that machine only', async () => {
    const w = world({ nodes: { [TARGET]: [HK], [SECOND]: [HK] }, passes: [() => answer(201, callerPassBody(callerPassClaims({ mach: [DEVICE, TARGET, SECOND] })))], replies: [() => answer(503, { error: 'no_link' }), () => answer(200, {})] })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect((await w.route.viaNode(SECOND, '~seal/hello', SEAL_INIT))?.status).toBe(200)
  })

  it('takes the next node the machine lists while the first is passed over', async () => {
    const w = world({
      nodes: { [TARGET]: [HK, TYO] },
      passes: [() => answer(201, callerPassBody(callerPassClaims())), () => answer(201, callerPassBody(callerPassClaims({ aud: `relay:${OTHER_NODE}` })))],
      replies: [() => answer(503, { error: 'no_link' }), () => answer(200, {})]
    })
    expect(await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)).toBeNull()
    expect((await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT))?.status).toBe(200)
    expect(w.sent[1].url.startsWith(`${OTHER_ORIGIN}/`)).toBe(true)
  })

  it('says a node was passed over, without the pass', async () => {
    const claims = callerPassClaims()
    const w = world({ passes: [() => answer(201, callerPassBody(claims))], replies: [() => answer(503, { error: 'no_link' })] })
    await w.route.viaNode(TARGET, '~seal/hello', SEAL_INIT)
    expect(w.logs.join('\n')).toContain(NODE)
    expect(w.logs.join('\n')).not.toContain(tokenOf(claims))
  })
})
