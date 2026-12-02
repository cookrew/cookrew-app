// WHO MAY OPEN A CARD'S PAGE REPLICA, AND HOW IT TRAVELS (main/replica/replica-route.ts).
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createReplicaRoute, dispatchUpgrade, replicaLineRefused, type ReplicaRouteDeps } from '../src/main/replica/replica-route'
import type { ReplicaCdp, ReplicaTap } from '../src/main/replica/replica-tap'
import type { TilePumpOptions } from '../src/main/replica/replica-tiles'
import { bridgeablePath } from '../src/main/socket-bridge'
import { relayLineHeaders } from '../src/main/seal-proof'
import { isReplicaSocketPath, replicaSocketPath, type ReplicaDown, type ReplicaTile } from '../src/shared/replica-wire'
import type { BrowserInstance } from '../src/main/browser-instance'

/** A client frame, masked as a browser sends it. */
function maskedText(payload: string): Buffer {
  const key = Buffer.from([1, 2, 3, 4])
  const data = Buffer.from(payload, 'utf8')
  const masked = Buffer.from(data.map((byte, index) => byte ^ key[index % 4]))
  const header = data.length < 126 ? Buffer.from([0x81, 0x80 | data.length]) : Buffer.from([0x81, 0x80 | 126, data.length >> 8, data.length & 0xff])
  return Buffer.concat([header, key, masked])
}

/** The text messages in what the server wrote (its frames are unmasked). */
function serverTexts(chunks: readonly Buffer[]): string[] {
  const out: string[] = []
  for (const chunk of chunks) {
    if (chunk.toString('latin1').startsWith('HTTP/1.1')) continue
    let len = chunk[1] & 0x7f
    let offset = 2
    if (len === 126) {
      len = chunk.readUInt16BE(2)
      offset = 4
    } else if (len === 127) {
      len = Number(chunk.readBigUInt64BE(2))
      offset = 10
    }
    out.push(chunk.subarray(offset, offset + len).toString('utf8'))
  }
  return out
}

function socketStub() {
  const writes: Buffer[] = []
  const listeners = new Map<string, Set<(value?: unknown) => void>>()
  let destroyed = false
  const emit = (name: string, value?: unknown): void => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(value)
  }
  const socket = {
    writes,
    emit,
    get destroyed() {
      return destroyed
    },
    writableLength: 0,
    write: vi.fn((chunk: unknown) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'latin1'))
      return true
    }),
    destroy: vi.fn(() => {
      if (destroyed) return
      destroyed = true
      emit('close')
    }),
    on: vi.fn((name: string, listener: (value?: unknown) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
      return socket
    }),
    once: vi.fn((name: string, listener: (value?: unknown) => void) => {
      const wrapped = (value?: unknown): void => {
        listeners.get(name)?.delete(wrapped)
        listener(value)
      }
      const set = listeners.get(name) ?? new Set()
      set.add(wrapped)
      listeners.set(name, set)
      return socket
    })
  }
  return socket
}

const request = (url: string, headers: Record<string, string> = {}): IncomingMessage =>
  ({ url, headers: { 'sec-websocket-key': 'k', host: 'localhost', ...headers } }) as unknown as IncomingMessage

function fakeInstance(overrides: Partial<BrowserInstance> = {}) {
  const cdp: ReplicaCdp = { send: vi.fn(async () => ({})), on: vi.fn(), off: vi.fn() }
  const instance = {
    viewportState: { width: 390, height: 844, mobile: true, revision: 1, ownerId: null, viewerCount: 0, agentHeld: false, transitioning: false },
    replicaTarget: vi.fn(() => cdp),
    onActiveTab: vi.fn(() => () => undefined),
    ...overrides
  }
  return instance as unknown as BrowserInstance & { replicaTarget: ReturnType<typeof vi.fn> }
}

function setup(overrides: Partial<ReplicaRouteDeps> = {}, instance = fakeInstance()) {
  let emit: (payload: string) => void = () => undefined
  const tap: ReplicaTap = {
    scroll: vi.fn(async () => undefined),
    checkpoint: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    control: vi.fn(async () => ({ x: 20, y: 30, inView: true })),
    input: vi.fn(async () => undefined),
    capture: vi.fn(async () => null)
  }
  const startTap = vi.fn(async (_cdp: ReplicaCdp, onPayload: (payload: string) => void) => {
    emit = onPayload
    return tap
  })
  const deps: ReplicaRouteDeps = {
    getInstance: vi.fn(async () => instance),
    enabled: () => true,
    paired: (credential) => credential === 'good',
    replicaOn: () => true,
    hub: { startTap, flushMs: 0 },
    ...overrides
  }
  const route = createReplicaRoute(deps)
  return { route, deps, tap, startTap, instance, emit: (payload: string) => emit(payload) }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))
const PATH = '/api/browser/card-1/replica?token=good'

describe('the replica’s own socket path', () => {
  it('is one per card, beside the live view’s, and the relay bridge may carry it', () => {
    expect(replicaSocketPath('card 1')).toBe('/api/browser/card%201/replica')
    expect(isReplicaSocketPath('/api/browser/card-1/replica')).toBe(true)
    expect(isReplicaSocketPath('/api/browser/card-1/stream')).toBe(false)
    expect(bridgeablePath('/api/browser/card-1/replica?token=x')).toBe(true)
    expect(bridgeablePath('/api/browser/card-1/stream')).toBe(true)
    expect(bridgeablePath('/api/browser/card-1/other')).toBe(false)
  })

  it('is refused on the plain relay line, and only there', () => {
    expect(replicaLineRefused('/api/browser/card-1/replica', true)).toBe(true)
    expect(replicaLineRefused('/api/browser/card-1/replica', false)).toBe(false)
    expect(replicaLineRefused('/api/browser/card-1/stream', true)).toBe(false)
  })
})

describe('who may open it', () => {
  it('nobody while the switch is off: no answer, no instance asked, no recorder', async () => {
    const instance = fakeInstance()
    const { route, deps, startTap } = setup({ replicaOn: () => false }, instance)
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    expect(socket.destroy).toHaveBeenCalled()
    expect(socket.writes).toHaveLength(0)
    expect(deps.getInstance).not.toHaveBeenCalled()
    expect(instance.replicaTarget).not.toHaveBeenCalled()
    expect(startTap).not.toHaveBeenCalled()
  })

  it('not a viewer without the pairing, from a foreign origin, for a card that does not stream, or with no key', async () => {
    const refused = [
      { deps: {}, req: request('/api/browser/card-1/replica?token=bad') },
      { deps: {}, req: request('/api/browser/card-1/replica') },
      { deps: {}, req: request(PATH, { origin: 'https://evil.example' }) },
      { deps: { enabled: () => false }, req: request(PATH) },
      { deps: {}, req: { url: PATH, headers: { host: 'localhost' } } as unknown as IncomingMessage }
    ]
    for (const one of refused) {
      const { route, deps } = setup(one.deps)
      const socket = socketStub()
      route.upgrade(one.req, socket as unknown as Duplex)
      await settle()
      expect(socket.destroy).toHaveBeenCalled()
      expect(socket.writes).toHaveLength(0)
      expect(deps.getInstance).not.toHaveBeenCalled()
    }
  })

  it('not a socket that came down the plain relay line: the relay would read the page', async () => {
    const { route, deps } = setup()
    const socket = socketStub()
    route.upgrade(request(PATH, relayLineHeaders()), socket as unknown as Duplex)
    await settle()
    expect(socket.destroy).toHaveBeenCalled()
    expect(deps.getInstance).not.toHaveBeenCalled()
  })

  it('not a viewer the card itself refuses', async () => {
    const instance = fakeInstance({ refusalFor: () => ({ state: 'offline', why: 'not yours' }) as never })
    const { route, startTap } = setup({}, instance)
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    expect(socket.destroy).toHaveBeenCalled()
    expect(startTap).not.toHaveBeenCalled()
  })

  it('a paired viewer from an allowed origin gets the replica, and its scroll reaches the card', async () => {
    const { route, emit, tap } = setup({ allowedOrigins: () => ['https://cookrew.dev'] })
    const socket = socketStub()
    route.upgrade(request(PATH, { origin: 'https://cookrew.dev' }), socket as unknown as Duplex)
    await settle()
    expect(socket.writes[0].toString('latin1')).toContain('101 Switching Protocols')
    emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    emit(JSON.stringify({ k: 'ev', e: { type: 4, data: { href: '', width: 390, height: 844 } } }))
    emit(JSON.stringify({ k: 'ev', e: { type: 2, data: { node: { type: 0, id: 1, childNodes: [] } } } }))
    const said = serverTexts(socket.writes).map((text) => JSON.parse(text) as ReplicaDown)
    expect(said.map((m) => m.t)).toEqual(['rhello', 'rsnap'])
    socket.emit('data', maskedText(JSON.stringify({ t: 'rscroll', gen: 1, id: 0, x: 0, y: 640 })))
    expect(tap.scroll).toHaveBeenCalledWith(0, 0, 640)
    expect(route.activeCount()).toBe(1)
    socket.destroy()
    expect(route.activeCount()).toBe(0)
  })

  it('a phone that asks for gzip gets the snapshot compressed; an old phone on the same card still gets it plain', async () => {
    const { route, emit } = setup()
    const asked = socketStub()
    const old = socketStub()
    route.upgrade(request(`${PATH}&enc=gzip`), asked as unknown as Duplex)
    route.upgrade(request(PATH), old as unknown as Duplex)
    await settle()
    const rows = Array.from({ length: 300 }, (_, n) => ({ type: 2, tagName: 'p', attributes: { class: 'row' }, childNodes: [{ type: 3, textContent: `row ${n}`, id: 100 + n }], id: 1000 + n }))
    emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    emit(JSON.stringify({ k: 'ev', e: { type: 4, data: { href: '', width: 390, height: 844 } } }))
    emit(JSON.stringify({ k: 'ev', e: { type: 2, data: { node: { type: 0, id: 1, childNodes: rows } } } }))
    const snapOf = (socket: ReturnType<typeof socketStub>) =>
      serverTexts(socket.writes)
        .map((text) => JSON.parse(text) as ReplicaDown)
        .filter((m) => m.t === 'rsnap')
    expect(snapOf(asked).length).toBeGreaterThan(0)
    expect(snapOf(asked).every((m) => m.t === 'rsnap' && m.enc === 'gzip')).toBe(true)
    expect(snapOf(old).length).toBeGreaterThan(0)
    expect(snapOf(old).every((m) => !('enc' in m))).toBe(true)
  })

  it('while an agent holds the card, a phone’s scroll does not move it and its tap is not pressed', async () => {
    const instance = fakeInstance()
    ;(instance.viewportState as { agentHeld: boolean }).agentHeld = true
    const { route, emit, tap } = setup({}, instance)
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    socket.emit('data', maskedText(JSON.stringify({ t: 'rscroll', gen: 1, id: 0, x: 0, y: 640 })))
    expect(tap.scroll).not.toHaveBeenCalled()
    socket.emit('data', maskedText(JSON.stringify({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })))
    await settle()
    expect(tap.control).not.toHaveBeenCalled()
    expect(tap.input).not.toHaveBeenCalled()
  })

  it('a phone’s tap on the replica is pressed on the card’s page', async () => {
    const { route, emit, tap } = setup()
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    socket.emit('data', maskedText(JSON.stringify({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })))
    await settle()
    expect(tap.control).toHaveBeenCalledWith('locate', [9])
    expect(vi.mocked(tap.input).mock.calls.map(([, params]) => params.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
  })

  it('a tile the card’s pump makes reaches the phone; once the phone leaves, the pump stops and nothing reaches it', async () => {
    const pumps: { send: (tile: ReplicaTile) => void; stop: ReturnType<typeof vi.fn> }[] = []
    const made = setup()
    const route = createReplicaRoute({
      ...made.deps,
      hub: {
        ...made.deps.hub,
        startTiles: (options) => {
          const pump = { send: options.send, stop: vi.fn(), refresh: vi.fn() }
          pumps.push(pump)
          return pump
        }
      }
    })
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    made.emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    const tile: ReplicaTile = { t: 'rtile', gen: 1, id: 9, seq: 1, w: 300, h: 200, data: '/9j/AAAA' }
    pumps[0].send(tile)
    expect(serverTexts(socket.writes).map((text) => JSON.parse(text) as ReplicaDown)).toContainEqual(tile)
    socket.destroy()
    await settle()
    expect(pumps[0].stop).toHaveBeenCalled()
    const before = socket.writes.length
    pumps[0].send(tile)
    expect(socket.writes).toHaveLength(before)
  })

  it('a phone that says when it draws (native=1): no tile round and no tile until it has drawn the gen, then every tile again', async () => {
    const pumps: { options: TilePumpOptions; refresh: ReturnType<typeof vi.fn> }[] = []
    const made = setup()
    const route = createReplicaRoute({
      ...made.deps,
      hub: {
        ...made.deps.hub,
        startTiles: (options) => {
          const pump = { stop: vi.fn(), refresh: vi.fn() }
          pumps.push({ options, refresh: pump.refresh })
          return pump
        }
      }
    })
    const socket = socketStub()
    route.upgrade(request(`${PATH}&enc=gzip&native=1`), socket as unknown as Duplex)
    await settle()
    made.emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    made.emit(JSON.stringify({ k: 'ev', e: { type: 2, timestamp: 1, data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { top: 0, left: 0 } } } }))
    const { gen, send } = pumps[0].options
    expect(gen()).toBeNull()
    const tile: ReplicaTile = { t: 'rtile', gen: 1, id: 9, seq: 1, w: 300, h: 200, data: '/9j/AAAA' }
    send(tile)
    const tilesWritten = (): ReplicaDown[] => serverTexts(socket.writes).map((text) => JSON.parse(text) as ReplicaDown).filter((m) => m.t === 'rtile')
    expect(tilesWritten()).toEqual([])
    pumps[0].refresh.mockClear()
    socket.emit('data', maskedText(JSON.stringify({ t: 'rnative', gen: 1 })))
    await settle()
    expect(gen()).toBe(1)
    expect(pumps[0].refresh).toHaveBeenCalledTimes(1)
    send(tile)
    expect(tilesWritten()).toEqual([tile])
  })

  it('a phone’s tap at a point of a tile, and its drag, are pressed inside that box on the card’s page', async () => {
    const { route, emit, tap } = setup()
    vi.mocked(tap.control).mockImplementation(async (name) => (name === 'spot' ? { x: 170, y: 500, tx: 300, ty: 500, inView: true } : null))
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    socket.emit('data', maskedText(JSON.stringify({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9, fx: 0.5, fy: 0.5 })))
    await settle()
    expect(tap.control).toHaveBeenCalledWith('spot', [9, 0.5, 0.5, 0.5, 0.5])
    expect(vi.mocked(tap.input).mock.calls.map(([, params]) => [params.type, params.x, params.y])).toEqual([
      ['mouseMoved', 170, 500],
      ['mousePressed', 170, 500],
      ['mouseReleased', 170, 500]
    ])
  })

  it('a card that has no page to record tells the phone to use the picture', async () => {
    const instance = fakeInstance({ replicaTarget: () => null } as never)
    const { route } = setup({}, instance)
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    const said = serverTexts(socket.writes).map((text) => JSON.parse(text) as ReplicaDown)
    expect(said[0]).toMatchObject({ t: 'rhello', picture: true })
    expect(socket.destroy).toHaveBeenCalled()
  })

  it('dropping a card closes its replica viewers and stops its recorder', async () => {
    const { route, tap } = setup()
    const socket = socketStub()
    route.upgrade(request(PATH), socket as unknown as Duplex)
    await settle()
    route.drop('card-1')
    await settle()
    expect(socket.destroy).toHaveBeenCalled()
    expect(tap.stop).toHaveBeenCalled()
  })
})

describe('the live view is untouched', () => {
  it('a live-view socket goes to the cast exactly as before, switch on or off', () => {
    for (const on of [true, false]) {
      const { route } = setup({ replicaOn: () => on })
      const cast = vi.fn()
      const replicaUpgrade = vi.spyOn(route, 'upgrade')
      const req = request('/api/browser/card-1/stream?token=good')
      const socket = socketStub() as unknown as Duplex
      dispatchUpgrade(route, cast)(req, socket)
      expect(cast).toHaveBeenCalledWith(req, socket)
      expect(replicaUpgrade).not.toHaveBeenCalled()
    }
  })

  it('a replica socket never reaches the cast', () => {
    const { route } = setup()
    const cast = vi.fn()
    const upgrade = vi.spyOn(route, 'upgrade').mockImplementation(() => undefined)
    dispatchUpgrade(route, cast)(request(PATH), socketStub() as unknown as Duplex)
    expect(cast).not.toHaveBeenCalled()
    expect(upgrade).toHaveBeenCalled()
  })
})
