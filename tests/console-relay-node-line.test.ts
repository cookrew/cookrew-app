import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sealFetchFor } from '../src/renderer/src/use/seal-fetch'
import { configureMachineScope, enterMachine, machineScope, relayFetch, resetMachineScopeForTests } from '../src/renderer/src/machine-scope'
import { createCallerPasses, type CallerPassAsk } from '../src/renderer/src/path/relay-caller-pass'
import { configureRelayNodes, noteRelayNodes, relayNodeFor, resetRelayNodesForTests, RELAY_NODE_UNHEALTHY_MS } from '../src/renderer/src/path/relay-node-book'
import { relayAccountMachines } from '../src/renderer/src/relay-machines'
import { NODE, NODE_ORIGIN, passAnswer } from './support/console-relay-pass-fixture'

/**
 * A MACHINE'S SEALED TRAFFIC THROUGH A STANDALONE RELAY NODE (path/relay-node-line.ts).
 *
 * When the account's desktops list says a machine holds a line at a node, the
 * console sends that machine's `~seal/` requests there with a caller pass,
 * never the account session; everything else stays on the registry as before.
 * A node that fails the first request of a session is passed over for the
 * registry, once, and for 60 s; a session that opened on the node stays there.
 */

const API = 'https://api.cookrew.dev'
const M = '11111111-1111-4111-8111-111111111111'
const M2 = '22222222-2222-4222-8222-222222222222'
const BASE = `${API}/api/m/${M}`
const BASE2 = `${API}/api/m/${M2}`
const SESSION = 'account-session-NEVER-AT-A-NODE'
const NODE_URL = `${NODE_ORIGIN}/api/m`
const REGISTRY_URL = `${API}/api/m`

interface Sent {
  readonly url: string
  readonly init: RequestInit
}

type Answer = (sent: Sent, nth: number) => Response | Promise<Response>
const ok = (): Response => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
const said = (status: number, error: string): Response => new Response(JSON.stringify({ error, message: 'x' }), { status, headers: { 'content-type': 'application/json' } })

let clock = { at: 5_000_000 }
let sent: Sent[] = []
let nodeAnswer: Answer = () => ok()
let registryAnswer: Answer = () => ok()
let ask: ReturnType<typeof vi.fn<CallerPassAsk>>
let mint: (at: number) => Response | null = (at) => passAnswer(at)

const atNode = (): Sent[] => sent.filter((one) => one.url === NODE_URL)
const atRegistry = (): Sent[] => sent.filter((one) => one.url === REGISTRY_URL)
const headersOf = (one: Sent): Record<string, string> => one.init.headers as Record<string, string>

function configure(options: { allowed?: readonly string[]; rows?: unknown } = {}): void {
  ask = vi.fn<CallerPassAsk>(async () => mint(clock.at))
  const passes = createCallerPasses({ ask, now: () => clock.at, random: () => 1 })
  configureRelayNodes({ allowedOrigins: options.allowed ?? [NODE_ORIGIN], passes, now: () => clock.at })
  noteRelayNodes(options.rows ?? [{ id: M, name: 'Mac', nodes: [{ id: NODE, origin: NODE_ORIGIN }] }])
}

beforeEach(() => {
  clock = { at: 5_000_000 }
  sent = []
  nodeAnswer = () => ok()
  registryAnswer = () => ok()
  mint = (at) => passAnswer(at)
  configureMachineScope({ relay: { origin: API, session: () => SESSION } })
  enterMachine(M)
  let nodeCalls = 0
  let registryCalls = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const one = { url: String(input), init }
      sent.push(one)
      if (one.url === NODE_URL) return nodeAnswer(one, ++nodeCalls)
      return registryAnswer(one, ++registryCalls)
    })
  )
  configure()
})

afterEach(() => {
  resetRelayNodesForTests()
  resetMachineScopeForTests()
  vi.unstubAllGlobals()
})

const hello = (line: typeof fetch, base = BASE): Promise<Response> =>
  line(`${base}/~seal/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"hello":1}' })

describe('which way a request goes', () => {
  it('sends the handshake to the node, at its one address, with a caller pass and no cookie', async () => {
    await hello(sealFetchFor(BASE))
    expect(atRegistry()).toHaveLength(0)
    expect(atNode()).toHaveLength(1)
    const [one] = atNode()
    expect(one.init).toMatchObject({ method: 'POST', mode: 'cors', credentials: 'omit', body: '{"hello":1}' })
    const headers = headersOf(one)
    expect(headers['x-cookrew-machine']).toBe(M)
    expect(headers['x-cookrew-route']).toBe('~seal/hello')
    expect(headers['content-type']).toBe('application/json')
    expect(headers['x-cookrew-session']).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    expect(ask).toHaveBeenCalledWith({ node: NODE, role: 'caller' })
  })

  it('never lets the account session reach a node, whatever the caller put on the request', async () => {
    const line = sealFetchFor(BASE)
    await line(`${BASE}/~seal/hello`, { method: 'POST', headers: { 'x-cookrew-session': SESSION, authorization: `Bearer ${SESSION}`, 'x-cookrew-machine': M2 }, body: '{}' })
    await line(`${BASE}/~seal/up?s=abc`, { method: 'POST', body: new Uint8Array([1, 2, 3]) })
    await line(`${BASE}/~seal/down?s=abc&from=0`, {})
    expect(atNode()).toHaveLength(3)
    for (const one of atNode()) {
      expect(JSON.stringify({ url: one.url, headers: one.init.headers })).not.toContain(SESSION)
      expect(headersOf(one).authorization).toBeUndefined()
      expect(headersOf(one)['x-cookrew-machine']).toBe(M)
    }
  })

  it('keeps the session’s whole life on the node: finish, up and down follow the hello', async () => {
    const line = sealFetchFor(BASE)
    await hello(line)
    await line(`${BASE}/~seal/finish`, { method: 'POST', body: '{}' })
    await line(`${BASE}/~seal/up?s=abc`, { method: 'POST', body: new Uint8Array([1]) })
    await line(`${BASE}/~seal/down?s=abc&from=3`, {})
    expect(atRegistry()).toHaveLength(0)
    expect(atNode().map((one) => headersOf(one)['x-cookrew-route'])).toEqual(['~seal/hello', '~seal/finish', '~seal/up?s=abc', '~seal/down?s=abc&from=3'])
    // One pass for all four.
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('leaves every plain request on the registry exactly as before', async () => {
    await sealFetchFor(BASE)(`${BASE}/api/fleet`, {})
    await relayFetch()(`${BASE}/api/fleet?x=1`, {})
    expect(atNode()).toHaveLength(0)
    expect(atRegistry()).toHaveLength(2)
    for (const one of atRegistry()) expect(headersOf(one)['x-cookrew-session']).toBe(SESSION)
    expect(ask).not.toHaveBeenCalled()
  })

  it('leaves a machine on the registry when its row names no node, or the registry is older than the field', async () => {
    configure({ rows: [{ id: M, name: 'Mac' }, { id: M2, name: 'Other', nodes: [] }] })
    await hello(sealFetchFor(BASE))
    enterMachine(M2)
    await hello(sealFetchFor(BASE2), BASE2)
    expect(atNode()).toHaveLength(0)
    expect(atRegistry()).toHaveLength(2)
    expect(headersOf(atRegistry()[0])['x-cookrew-session']).toBe(SESSION)
    expect(ask).not.toHaveBeenCalled()
  })

  it('refuses a node whose origin the page was not built to reach (defense in depth beside the CSP)', async () => {
    configure({ allowed: ['https://relay-tyo.cookrew.dev'] })
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(0)
    expect(atRegistry()).toHaveLength(1)
    expect(ask).not.toHaveBeenCalled()
    expect(relayNodeFor(M)).toBeNull()
  })

  it('takes no node whose origin is not an exact https origin, even one on the list', async () => {
    const loose = ['http://relay-hkg.cookrew.dev', 'https://relay-hkg.cookrew.dev/', 'https://relay-hkg.cookrew.dev/api']
    for (const origin of loose) {
      configure({ allowed: [origin], rows: [{ id: M, name: 'Mac', nodes: [{ id: NODE, origin }] }] })
      expect(relayNodeFor(M)).toBeNull()
    }
  })

  it('takes the nodes of the desktops list the console reads (relayAccountMachines)', async () => {
    resetRelayNodesForTests()
    configure({ rows: [] })
    expect(relayNodeFor(M)).toBeNull()
    const rows = [{ id: M, name: 'Mac', online: true, nodes: [{ id: NODE, origin: NODE_ORIGIN }] }]
    const read = await relayAccountMachines({ ...machineScope(), machineId: null }, async () => new Response(JSON.stringify(rows), { status: 200 }))
    expect(read.ok).toBe(true)
    expect(relayNodeFor(M)?.node).toEqual({ id: NODE, origin: NODE_ORIGIN })
  })
})

describe('when the node fails the first request of a session', () => {
  const failures: Array<[string, () => Response | Promise<Response>]> = [
    ['no answer at all', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['503 no_link', () => said(503, 'no_link')],
    ['502', () => said(502, 'no_link')],
    ['500', () => new Response('', { status: 500 })],
    ['403 sealed-only', () => said(403, 'sealed-only')],
    ['403 bad_origin', () => said(403, 'bad_origin')],
    ['404 not_found (the pass names no such machine)', () => said(404, 'not_found')]
  ]

  for (const [why, failure] of failures) {
    it(`asks the registry once instead, with the account session: ${why}`, async () => {
      nodeAnswer = () => failure()
      registryAnswer = () => new Response('{"from":"registry"}', { status: 200 })
      const line = sealFetchFor(BASE)
      const answer = await hello(line)
      expect(await answer.json()).toEqual({ from: 'registry' })
      expect(atNode()).toHaveLength(1)
      expect(atRegistry()).toHaveLength(1)
      const [retry] = atRegistry()
      expect(retry.init).toMatchObject({ method: 'POST', body: '{"hello":1}', credentials: 'omit' })
      expect(headersOf(retry)).toMatchObject({ 'x-cookrew-session': SESSION, 'x-cookrew-route': '~seal/hello', 'x-cookrew-machine': M })
      // The rest of that session is the registry's: it is never split.
      await line(`${BASE}/~seal/finish`, { method: 'POST', body: '{}' })
      expect(atNode()).toHaveLength(1)
      expect(atRegistry()).toHaveLength(2)
    })
  }

  it('401 from the node: a new pass, and the node once more', async () => {
    nodeAnswer = (_one, nth) => (nth === 1 ? said(401, 'unauthenticated') : ok())
    const answer = await hello(sealFetchFor(BASE))
    expect(answer.status).toBe(200)
    expect(atNode()).toHaveLength(2)
    expect(atRegistry()).toHaveLength(0)
    const [first, second] = atNode().map((one) => headersOf(one)['x-cookrew-session'])
    expect(second).not.toBe(first)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('401 again on the new pass: the registry', async () => {
    nodeAnswer = () => said(401, 'unauthenticated')
    const answer = await hello(sealFetchFor(BASE))
    expect(answer.status).toBe(200)
    expect(atNode()).toHaveLength(2)
    expect(atRegistry()).toHaveLength(1)
  })

  it('no pass to be had (the registry is busy): the registry carries it, and the node is not asked', async () => {
    mint = () => new Response('{"error":"rate_limited"}', { status: 429, headers: { 'retry-after': '60' } })
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(0)
    expect(atRegistry()).toHaveLength(1)
    expect(headersOf(atRegistry()[0])['x-cookrew-session']).toBe(SESSION)
  })

  it('passes the node over for 60 s for that machine, then tries it again', async () => {
    nodeAnswer = () => said(503, 'no_link')
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(1)
    nodeAnswer = () => ok()
    clock.at += RELAY_NODE_UNHEALTHY_MS - 1
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(1)
    expect(atRegistry()).toHaveLength(2)
    clock.at += 1
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(2)
    expect(RELAY_NODE_UNHEALTHY_MS).toBe(60_000)
  })

  it('passes it over for that machine only', async () => {
    configure({ rows: [{ id: M, name: 'Mac', nodes: [{ id: NODE, origin: NODE_ORIGIN }] }, { id: M2, name: 'Other', nodes: [{ id: NODE, origin: NODE_ORIGIN }] }] })
    nodeAnswer = (_one, nth) => (nth === 1 ? said(503, 'no_link') : ok())
    await hello(sealFetchFor(BASE))
    enterMachine(M2)
    await hello(sealFetchFor(BASE2), BASE2)
    expect(atNode().map((one) => headersOf(one)['x-cookrew-machine'])).toEqual([M, M2])
  })
})

describe('what is the Mac’s answer, and what is not the node failing', () => {
  it('a refusal the Mac itself sent through the node is its answer: not retried, the node not passed over', async () => {
    nodeAnswer = () => new Response(JSON.stringify({ error: 'no such code' }), { status: 403 })
    const answer = await hello(sealFetchFor(BASE))
    expect(answer.status).toBe(403)
    expect(await answer.json()).toEqual({ error: 'no such code' })
    expect(atRegistry()).toHaveLength(0)
    nodeAnswer = () => ok()
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(2)
  })

  it('an abort is the caller’s, not the node’s', async () => {
    nodeAnswer = () => Promise.reject(new DOMException('stopped', 'AbortError'))
    await expect(hello(sealFetchFor(BASE))).rejects.toMatchObject({ name: 'AbortError' })
    expect(atRegistry()).toHaveLength(0)
    nodeAnswer = () => ok()
    await hello(sealFetchFor(BASE))
    expect(atNode()).toHaveLength(2)
  })
})

describe('a session that opened on the node', () => {
  it('stays there when the node fails part-way: the failure is the seal’s to recover from, and the next session takes the registry', async () => {
    const line = sealFetchFor(BASE)
    await hello(line)
    nodeAnswer = () => said(503, 'no_link')
    const up = await line(`${BASE}/~seal/up?s=abc`, { method: 'POST', body: new Uint8Array([1]) })
    expect(up.status).toBe(503)
    nodeAnswer = () => Promise.reject(new TypeError('Failed to fetch'))
    await expect(line(`${BASE}/~seal/down?s=abc&from=0`, {})).rejects.toThrow(TypeError)
    expect(atRegistry()).toHaveLength(0)
    // The seal's recovery opens a new session: through the registry while the node is passed over.
    await hello(sealFetchFor(BASE))
    expect(atRegistry()).toHaveLength(1)
    expect(atNode()).toHaveLength(3)
  })

  it('takes one new pass on a 401 part-way, and stays on the node', async () => {
    const line = sealFetchFor(BASE)
    await hello(line)
    nodeAnswer = (_one, nth) => (nth === 2 ? said(401, 'unauthenticated') : ok())
    const up = await line(`${BASE}/~seal/up?s=abc`, { method: 'POST', body: new Uint8Array([1]) })
    expect(up.status).toBe(200)
    expect(atNode()).toHaveLength(3)
    expect(atRegistry()).toHaveLength(0)
  })
})
