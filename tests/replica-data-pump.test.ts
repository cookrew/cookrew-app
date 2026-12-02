// THE LOW-DATA TILE PLAN (main/replica/replica-tiles.ts, replica-hub.ts, replica-route.ts).
//
// Owner 2026-12-02: a card with one cross-origin frame cost 0.7-2.2 GB/hour.
// A phone that asked `data=low` gets, on its card: one round every 1.5 s, at
// most two nodes, 1x density and JPEG quality 35, and no tile for a node whose
// picture did not change. That plan is the card's ONLY while every asking
// viewer is low; one high viewer keeps today's plan for everyone.
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { ReplicaHub } from '../src/main/replica/replica-hub'
import { createReplicaRoute } from '../src/main/replica/replica-route'
import type { ReplicaRouteDeps } from '../src/main/replica/replica-route'
import type { ReplicaCdp, ReplicaTap } from '../src/main/replica/replica-tap'
import {
  REPLICA_TILE_DENSITY_MAX,
  REPLICA_TILE_LOW_DENSITY,
  REPLICA_TILE_LOW_MS,
  REPLICA_TILE_LOW_NODES,
  REPLICA_TILE_LOW_QUALITY,
  REPLICA_TILE_MS,
  REPLICA_TILE_NODES,
  REPLICA_TILE_QUALITY,
  REPLICA_TILE_QUALITY_DENSE,
  startTilePump,
  type TileClip,
  type TilePage,
  type TilePumpOptions
} from '../src/main/replica/replica-tiles'
import type { BrowserInstance } from '../src/main/browser-instance'
import type { ReplicaTile } from '../src/shared/replica-wire'

const VIEW = { sx: 0, sy: 300, vw: 390, vh: 844, dpr: 2 }
const box = (id: number, x: number, y: number, w = 300, h = 200) => ({ id, x, y, w, h })

function clock() {
  let now = 0
  const pending: { at: number; run: () => void }[] = []
  return {
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run }
      pending.push(timer)
      return () => void pending.splice(pending.indexOf(timer), 1)
    },
    pending: () => pending.length,
    advance: async (ms: number) => {
      now += ms
      for (const timer of pending.filter((t) => t.at <= now)) {
        pending.splice(pending.indexOf(timer), 1)
        timer.run()
      }
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    }
  }
}

function fakePage(rois: () => unknown, picture: (clip: TileClip, call: number) => string | null = (_clip, call) => `/9j/${String(call).padStart(4, 'A')}`) {
  const clips: TileClip[] = []
  const qualities: number[] = []
  const page: TilePage = {
    rois: async () => rois(),
    capture: async (clip, quality) => {
      clips.push(clip)
      qualities.push(quality)
      return picture(clip, clips.length)
    }
  }
  return { page, clips, qualities }
}

function pump(page: TilePage, options: { gen?: number | null; dpr?: number; low?: () => boolean } = {}) {
  const time = clock()
  const sent: ReplicaTile[] = []
  const gen = { value: options.gen === undefined ? 4 : options.gen }
  const dpr = { value: options.dpr ?? 1 }
  const low = options.low ?? (() => false)
  const running = startTilePump({ page, gen: () => gen.value, density: () => dpr.value, low, send: (tile) => sent.push(tile), schedule: time.schedule })
  return { time, sent, running, gen, dpr }
}

describe('the low-data plan', () => {
  it('is 1.5 s a round, two nodes, 1x, JPEG quality 35; today’s plan is untouched', () => {
    expect(REPLICA_TILE_LOW_MS).toBe(1500)
    expect(REPLICA_TILE_LOW_NODES).toBe(2)
    expect(REPLICA_TILE_LOW_DENSITY).toBe(1)
    expect(REPLICA_TILE_LOW_QUALITY).toBe(35)
    expect(REPLICA_TILE_MS).toBe(400)
    expect(REPLICA_TILE_NODES).toBe(4)
    expect(REPLICA_TILE_QUALITY).toBe(60)
    expect(REPLICA_TILE_QUALITY_DENSE).toBe(50)
    expect(REPLICA_TILE_DENSITY_MAX).toBe(2)
  })

  it('even a 3x viewer gets 1x tiles at quality 35, and only the first two nodes', async () => {
    const boxes = Array.from({ length: 5 }, (_, i) => box(10 + i, 0, i * 100, 50, 50))
    const { page, clips, qualities } = fakePage(() => ({ ...VIEW, boxes }))
    const { time, sent, running } = pump(page, { dpr: 3, low: () => true })
    await time.advance(0)
    expect(clips).toEqual([
      { x: 0, y: 300, width: 50, height: 50, scale: 0.5 },
      { x: 0, y: 400, width: 50, height: 50, scale: 0.5 }
    ])
    expect(qualities).toEqual([REPLICA_TILE_LOW_QUALITY, REPLICA_TILE_LOW_QUALITY])
    expect(sent.map((tile) => [tile.id, tile.seq, tile.w, tile.h])).toEqual([
      [10, 1, 50, 50],
      [11, 2, 50, 50]
    ])
    running.stop()
  })

  it('runs every 1500 ms: no round at 1499, one at 1500', async () => {
    const { page, clips } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }))
    const { time, running } = pump(page, { low: () => true })
    await time.advance(0)
    expect(clips).toHaveLength(1)
    await time.advance(REPLICA_TILE_LOW_MS - 1)
    expect(clips).toHaveLength(1)
    await time.advance(1)
    expect(clips).toHaveLength(2)
    running.stop()
  })

  it('does not send an unchanged node again; a refresh (a viewer joined) sends it once more', async () => {
    const { page } = fakePage(() => ({ ...VIEW, boxes: [box(7, 20, 100)] }), () => '/9j/SAME')
    const { time, sent, running } = pump(page, { low: () => true })
    await time.advance(0)
    await time.advance(REPLICA_TILE_LOW_MS)
    await time.advance(REPLICA_TILE_LOW_MS)
    expect(sent).toHaveLength(1)
    running.refresh()
    await time.advance(REPLICA_TILE_LOW_MS)
    expect(sent.map((tile) => tile.seq)).toEqual([1, 2])
    running.stop()
  })

  it('one high viewer among low ones keeps today’s plan for the whole card', async () => {
    // This is the pump with the hub's answer flipped mid-run: the next round is the high plan.
    const boxes = Array.from({ length: 4 }, (_, i) => box(10 + i, 0, i * 100, 50, 50))
    const { page, qualities } = fakePage(() => ({ ...VIEW, boxes }))
    let low = true
    const { time, sent, running } = pump(page, { dpr: 3, low: () => low })
    await time.advance(0)
    expect(sent.map((tile) => tile.id)).toEqual([10, 11])
    low = false
    await time.advance(REPLICA_TILE_LOW_MS)
    expect(sent.map((tile) => tile.id)).toEqual([10, 11, 10, 11, 12, 13])
    // A high round is 2x at the dense quality; the low rounds were 1x at 35.
    expect(qualities).toEqual([35, 35, 50, 50, 50, 50])
    running.stop()
  })
})

describe('which plan a card is on (replica-hub.ts)', () => {
  function timers() {
    const pending: { at: number; run: () => void }[] = []
    let now = 0
    return {
      schedule: (run: () => void, ms: number) => {
        const timer = { at: now + ms, run }
        pending.push(timer)
        return () => void pending.splice(pending.indexOf(timer), 1)
      },
      advance: (ms: number) => {
        now += ms
        for (const timer of pending.filter((t) => t.at <= now)) {
          pending.splice(pending.indexOf(timer), 1)
          timer.run()
        }
      }
    }
  }

  function setup() {
    const cdp: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const source = { viewportState: { scale: 3 }, replicaTarget: vi.fn(() => cdp), onActiveTab: vi.fn(() => () => undefined) }
    const tap: ReplicaTap = {
      scroll: vi.fn(async () => undefined),
      checkpoint: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      control: vi.fn(async () => ({})),
      input: vi.fn(async () => undefined),
      capture: vi.fn(async () => null)
    }
    const pumps: { options: TilePumpOptions; pump: { refresh: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> } }[] = []
    const hub = new ReplicaHub(source as never, {
      startTap: async () => tap,
      startTiles: (options) => {
        const pump = { refresh: vi.fn(), stop: vi.fn() }
        pumps.push({ options, pump })
        return pump
      }
    })
    return { hub, pumps, time: timers() }
  }

  it('is low only while every asking viewer is low', async () => {
    const { hub, pumps } = setup()
    expect(await hub.enter(true)).toBe(true)
    expect(pumps[0].options.low?.()).toBe(true)
    expect(await hub.enter(true)).toBe(true)
    expect(pumps[0].options.low?.()).toBe(true)
    expect(await hub.enter(false)).toBe(true)
    // One high viewer: the card is on today's plan.
    expect(pumps[0].options.low?.()).toBe(false)
    hub.leave(false)
    expect(pumps[0].options.low?.()).toBe(true)
    hub.leave(true)
    expect(pumps[0].options.low?.()).toBe(true)
    hub.leave(true)
    // Nobody is watching: the pump stopped, so there is no stricter plan left running.
    expect(pumps[0].pump.stop).toHaveBeenCalled()
    expect(pumps[0].options.low?.()).toBe(false)
  })

  it('a card whose only viewer is high stays on today’s plan', async () => {
    const { hub, pumps } = setup()
    expect(await hub.enter(false)).toBe(true)
    expect(pumps[0].options.low?.()).toBe(false)
  })
})

describe('the socket’s data=low reaches the card’s plan (replica-route.ts)', () => {
  const request = (url: string): IncomingMessage => ({ url, headers: { 'sec-websocket-key': 'k', host: 'localhost' } }) as unknown as IncomingMessage

  function socketStub() {
    const writes: Buffer[] = []
    const listeners = new Map<string, Set<(value?: unknown) => void>>()
    let destroyed = false
    const socket = {
      writes,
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
        for (const listener of [...(listeners.get('close') ?? [])]) listener()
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

  it('a low viewer makes the pump low; a high viewer joining makes it high again', async () => {
    const cdp: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const tap: ReplicaTap = {
      scroll: vi.fn(async () => undefined),
      checkpoint: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      control: vi.fn(async () => ({})),
      input: vi.fn(async () => undefined),
      capture: vi.fn(async () => null)
    }
    const instance = {
      viewportState: { width: 390, height: 844, mobile: true, revision: 1, ownerId: null, viewerCount: 0, agentHeld: false, transitioning: false },
      replicaTarget: vi.fn(() => cdp),
      onActiveTab: vi.fn(() => () => undefined)
    } as unknown as BrowserInstance
    const pumps: TilePumpOptions[] = []
    const deps: ReplicaRouteDeps = {
      getInstance: async () => instance,
      enabled: () => true,
      paired: (credential) => credential === 'good',
      replicaOn: () => true,
      hub: {
        startTap: async () => tap,
        startTiles: (options) => {
          pumps.push(options)
          return { refresh: vi.fn(), stop: vi.fn() }
        }
      }
    }
    const route = createReplicaRoute(deps)
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))
    const low = socketStub()
    route.upgrade(request('/api/browser/card-1/replica?token=good&data=low'), low as unknown as Duplex)
    await settle()
    expect(pumps[0].low?.()).toBe(true)
    const high = socketStub()
    route.upgrade(request('/api/browser/card-1/replica?token=good&native=1'), high as unknown as Duplex)
    await settle()
    expect(pumps[0].low?.()).toBe(false)
    high.destroy()
    await settle()
    expect(pumps[0].low?.()).toBe(true)
    route.shutdown()
  })
})
