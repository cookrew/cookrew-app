// GET /api/browser/:id/replica/res — A REF'S BYTES, ON THE REPLICA'S OWN LINE AND GUARDS (main/replica/replica-res-route.ts).
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserInstance } from '../src/main/browser-instance'
import { createReplicaRoute, type ReplicaRouteDeps } from '../src/main/replica/replica-route'
import type { ReplicaCdp, ReplicaTap } from '../src/main/replica/replica-tap'
import { relayLineHeaders } from '../src/main/seal-proof'
import { replicaResourcePath, REPLICA_RESOURCE_MAX } from '../src/shared/replica-resources'
import { joinSnapshot, replicaSocketPath, type ReplicaSnapshot } from '../src/shared/replica-wire'
import { socketStub } from './support/replica-socket-stub'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9])
const HELLO = JSON.stringify({ k: 'hello', title: 'Feed', vw: 390, vh: 844 })
const snapshotWith = (src: string): string =>
  JSON.stringify({ k: 'ev', e: { type: 2, timestamp: 2, data: { node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'img', attributes: { src }, childNodes: [] }] } } } })

/** A card page's CDP session that loads every resource as `body` (its own loader, never Node's). */
function pageCdp(body: Buffer, headers: Record<string, string> = { 'content-type': 'image/png' }): ReplicaCdp & { send: ReturnType<typeof vi.fn> } {
  return {
    send: vi.fn(async (method: string) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top', url: 'https://site.example/feed' } } }
      if (method === 'Network.loadNetworkResource') return { resource: { success: true, httpStatusCode: 200, stream: 'h', headers } }
      if (method === 'IO.read') return { data: body.toString('base64'), base64Encoded: true, eof: true }
      return {}
    }),
    on: vi.fn(),
    off: vi.fn()
  }
}

function card(cdp: ReplicaCdp, overrides: Partial<BrowserInstance> = {}): BrowserInstance {
  return {
    viewportState: { width: 390, height: 844, mobile: true, revision: 1, ownerId: null, viewerCount: 0, agentHeld: false, transitioning: false },
    replicaTarget: () => cdp,
    onActiveTab: () => () => undefined,
    ...overrides
  } as unknown as BrowserInstance
}

const tap = (): ReplicaTap => ({
  scroll: vi.fn(async () => undefined),
  checkpoint: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
  control: vi.fn(async () => null),
  input: vi.fn(async () => undefined),
  capture: vi.fn(async () => null)
})

function setup(cards: Record<string, BrowserInstance>, overrides: Partial<ReplicaRouteDeps> = {}) {
  const emitters = new Map<ReplicaCdp, (payload: string) => void>()
  const deps: ReplicaRouteDeps = {
    getInstance: vi.fn(async (id: string) => cards[id] ?? null),
    enabled: () => true,
    paired: (credential) => credential === 'good',
    replicaOn: () => true,
    hub: {
      startTap: async (cdp, onPayload) => {
        emitters.set(cdp, onPayload)
        return tap()
      },
      flushMs: 0
    },
    ...overrides
  }
  const route = createReplicaRoute(deps)
  /** A phone opens the card's replica: its hub and recorder start. */
  const open = async (id: string): Promise<void> => {
    route.upgrade({ url: `${replicaSocketPath(id)}?token=good`, headers: { 'sec-websocket-key': 'k', host: 'localhost' } } as unknown as IncomingMessage, socketStub() as never)
    await new Promise((resolve) => setImmediate(resolve))
  }
  const record = (id: string, ...payloads: string[]): void => {
    const emit = emitters.get((cards[id] as unknown as { replicaTarget: () => ReplicaCdp }).replicaTarget())
    for (const payload of payloads) emit?.(payload)
  }
  return { route, deps, open, record }
}

/** A finished response: status, headers and body. */
function ask(route: ReturnType<typeof createReplicaRoute>, url: string, headers: Record<string, string> = { authorization: 'Bearer good' }, method = 'GET') {
  const out = { status: 0, headers: {} as Record<string, unknown>, body: Buffer.alloc(0) }
  const response = {
    writeHead: vi.fn((status: number, head?: Record<string, unknown>) => {
      out.status = status
      out.headers = head ?? {}
      return response
    }),
    end: vi.fn((body?: Buffer | string) => {
      out.body = body === undefined ? Buffer.alloc(0) : Buffer.from(body)
      return response
    })
  }
  const request = { url, method, headers: { host: 'localhost', ...headers } } as unknown as IncomingMessage
  return route.serveResource(request, response as unknown as ServerResponse).then((handled) => ({ handled, ...out }))
}

const refIn = (route: ReturnType<typeof createReplicaRoute>, id: string, gen: number): string => {
  const hub = route.hubOf(id)
  const chunks = (hub?.session.replay() ?? []).filter((m): m is ReplicaSnapshot => m.t === 'rsnap')
  return /cookrewref:([0-9a-f]{8})/.exec(joinSnapshot(chunks, gen) ?? '')?.[1] ?? ''
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a ref’s bytes over the replica’s route', () => {
  it('a ref of the snapshot on screen is served with its bytes and type, read through the card page’s CDP and never by Node', async () => {
    const cdp = pageCdp(PNG)
    const { route, open, record } = setup({ 'card-1': card(cdp) })
    const nodeFetch = vi.spyOn(globalThis, 'fetch')
    await open('card-1')
    record('card-1', HELLO, snapshotWith('/media/hero.png'))
    const answer = await ask(route, replicaResourcePath('card-1', 1, refIn(route, 'card-1', 1)))
    expect(answer).toMatchObject({ handled: true, status: 200, body: PNG })
    expect(answer.headers).toMatchObject({ 'content-type': 'image/png', 'content-length': PNG.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    expect(cdp.send).toHaveBeenCalledWith('Network.loadNetworkResource', expect.objectContaining({ url: 'https://site.example/media/hero.png', frameId: 'top' }))
    expect(nodeFetch).not.toHaveBeenCalled()
  })

  it('another gen’s ref, a ref the gen never named, and another card’s ref are 404', async () => {
    const cards = { 'card-1': card(pageCdp(PNG)), 'card-2': card(pageCdp(PNG)) }
    const { route, open, record } = setup(cards)
    await open('card-1')
    await open('card-2')
    record('card-1', HELLO, snapshotWith('https://cdn.example/hero.png'))
    record('card-2', HELLO, snapshotWith('https://cdn.example/hero.png'))
    const mine = refIn(route, 'card-1', 1)
    expect((await ask(route, replicaResourcePath('card-1', 2, mine))).status).toBe(404)
    expect((await ask(route, replicaResourcePath('card-1', 1, 'deadbeef'))).status).toBe(404)
    // The same picture on another card is another ref: card-1's opens nothing there.
    expect(refIn(route, 'card-2', 1)).not.toBe(mine)
    expect((await ask(route, replicaResourcePath('card-2', 1, mine))).status).toBe(404)
    record('card-1', HELLO)
    expect((await ask(route, replicaResourcePath('card-1', 1, mine))).status).toBe(404)
  })

  it('a resource over REPLICA_RESOURCE_MAX is refused (413), and its bytes never leave', async () => {
    const { route, open, record } = setup({ 'card-1': card(pageCdp(PNG, { 'content-type': 'image/png', 'content-length': String(REPLICA_RESOURCE_MAX + 1) })) })
    await open('card-1')
    record('card-1', HELLO, snapshotWith('https://cdn.example/huge.png'))
    const answer = await ask(route, replicaResourcePath('card-1', 1, refIn(route, 'card-1', 1)))
    expect(answer.status).toBe(413)
    expect(answer.body.includes(PNG)).toBe(false)
  })

  it('the plain relay line is refused before anything is read', async () => {
    const cdp = pageCdp(PNG)
    const { route, open, record } = setup({ 'card-1': card(cdp) })
    await open('card-1')
    record('card-1', HELLO, snapshotWith('https://cdn.example/hero.png'))
    const answer = await ask(route, replicaResourcePath('card-1', 1, refIn(route, 'card-1', 1)), { authorization: 'Bearer good', ...relayLineHeaders() })
    expect(answer.status).toBe(403)
    expect(cdp.send).not.toHaveBeenCalledWith('Network.loadNetworkResource', expect.anything())
  })

  it('an unpaired caller, a viewer the card refuses, and a card with no replica running are refused', async () => {
    const refusing = card(pageCdp(PNG), { refusalFor: () => ({ state: 'offline', message: 'not yours' }) } as unknown as Partial<BrowserInstance>)
    const { route, open, record } = setup({ 'card-1': card(pageCdp(PNG)), 'card-x': refusing, 'card-idle': card(pageCdp(PNG)) })
    await open('card-1')
    record('card-1', HELLO, snapshotWith('https://cdn.example/hero.png'))
    const path = replicaResourcePath('card-1', 1, refIn(route, 'card-1', 1))
    expect((await ask(route, path, {})).status).toBe(401)
    expect((await ask(route, path, { authorization: 'Bearer wall-read-only' })).status).toBe(401)
    expect((await ask(route, `${path}&token=good`, {})).status).toBe(200)
    expect((await ask(route, replicaResourcePath('card-x', 1, 'deadbeef'))).status).toBe(403)
    expect((await ask(route, replicaResourcePath('card-idle', 1, 'deadbeef'))).status).toBe(404)
    expect((await ask(route, replicaResourcePath('card-gone', 1, 'deadbeef'))).status).toBe(404)
  })

  it('with the switch off it is not there (404), and nothing about the card is looked up', async () => {
    const { route, deps } = setup({ 'card-1': card(pageCdp(PNG)) }, { replicaOn: () => false })
    expect((await ask(route, replicaResourcePath('card-1', 1, 'deadbeef'))).status).toBe(404)
    expect(deps.getInstance).not.toHaveBeenCalled()
  })

  it('answers only its own path, only GET, and only a well-formed ask', async () => {
    const { route } = setup({ 'card-1': card(pageCdp(PNG)) })
    expect((await ask(route, '/api/browser/card-1/thumb')).handled).toBe(false)
    expect((await ask(route, replicaSocketPath('card-1'))).handled).toBe(false)
    expect((await ask(route, replicaResourcePath('card-1', 1, 'deadbeef'), { authorization: 'Bearer good' }, 'POST')).status).toBe(405)
    expect((await ask(route, '/api/browser/card-1/replica/res?gen=1&ref=../../x')).status).toBe(400)
  })
})
