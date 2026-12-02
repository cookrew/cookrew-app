// LOW DATA END TO END IN REAL CHROME: THE SAME CARD, TWO PLANS.
//
// Opt-in (COOKREW_REAL_CHROME_TEST=1). One card page holds two marked ROI nodes
// whose text changes every 100 ms, so each round makes two new pictures. A
// viewer that asks `data=low` is the only viewer: the pump is the low plan
// (1.5 s, two nodes, 1x, quality 35). It is closed, and a viewer that asks for
// nothing is the only viewer: today’s plan (400 ms, four nodes, 2x on a 3x
// phone, quality 50). The second run must send more tiles, at bigger sizes and
// more bytes, on the very same page.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import {
  REPLICA_TILE_DENSITY_MAX,
  REPLICA_TILE_LOW_DENSITY,
  REPLICA_TILE_LOW_MS,
  REPLICA_TILE_MS
} from '../src/main/replica/replica-tiles'
import type { ReplicaDown, ReplicaTile } from '../src/shared/replica-wire'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-1'
const PHONE = { width: 390, height: 844, mobile: true }
const PHONE_SCALE = 3
const WINDOW_MS = 4_200

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Two regions</title>
<style>body{margin:0;font:20px/40px monospace}#a,#b{width:80px;height:40px;margin:8px;background:#a0f;color:#fff;text-align:center}</style>
<div id="a" data-cookrew-roi="1">0</div>
<div id="b" data-cookrew-roi="1">0</div>
<script>let n = 0; setInterval(() => { n += 1; document.getElementById('a').textContent = String(n); document.getElementById('b').textContent = String(n * 2) }, 100)</script>`

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(50)
  }
}

interface Arrived {
  readonly tile: ReplicaTile
  readonly at: number
}

interface Run {
  readonly tiles: Arrived[]
  readonly bytes: number
  readonly windowMs: number
}

describe.skipIf(!enabled)('low data in real Chrome: the same card, a low viewer and a default viewer', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-data-'))
  let server: http.Server
  let port = 0
  let instance: HeadlessInstance
  let route: ReplicaRoute
  let low: Run
  let high: Run

  /** One viewer, alone on the card: wait for its first tile, then count for the window. */
  async function collect(query: string): Promise<Run> {
    const arrived: Arrived[] = []
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/browser/${CARD}/replica?token=tok${query}`)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve())
      socket.addEventListener('error', () => reject(new Error('the replica socket failed')))
    })
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as ReplicaDown
      if (message.t === 'rtile') arrived.push({ tile: message, at: Date.now() })
    })
    await until(() => arrived.length > 0, 'the first tile arrives', 30_000)
    const from = Date.now()
    await sleep(WINDOW_MS)
    socket.close()
    await until(() => route.activeCount() === 0, 'the viewer is gone')
    const tiles = arrived.filter((one) => one.at >= from)
    // What this viewer received of the window's tiles, as text on the wire.
    const bytes = tiles.reduce((sum, one) => sum + JSON.stringify(one.tile).length, 0)
    return { tiles, bytes, windowMs: WINDOW_MS }
  }

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      if ((request.url ?? '') === '/card') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE)
      response.writeHead(404).end()
    })
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: { lingerMs: 0 }
    })
    server.on('upgrade', dispatchUpgrade(route, (_request, socket) => socket.destroy()))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: PHONE.width,
      height: PHONE.height,
      tabs: [{ id: 'tab-a', url: `http://127.0.0.1:${port}/card`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    instance.registerViewportViewer('test')
    instance.claimViewport('test', { ...PHONE, scale: PHONE_SCALE })
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the card page loads')
    await until(
      async () => (await instance.evaluate(`document.getElementById('a').getBoundingClientRect().width`)) === 80,
      'the two regions are laid out'
    )
    // One viewer at a time, so the card is on exactly one plan each run.
    low = await collect('&data=low')
    high = await collect('')
  }, 120_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('sends fewer tiles on the low plan over the same window on the same page', () => {
    const perMinute = (run: Run): number => Math.round((run.bytes * 60_000) / run.windowMs)
    // A measurement line for the run's report; the assertions below are the test.
    process.stdout.write(
      `[replica-data] low ${low.tiles.length} tiles ${low.bytes} B (~${perMinute(low)} B/min); ` +
        `default ${high.tiles.length} tiles ${high.bytes} B (~${perMinute(high)} B/min)\n`
    )
    expect(low.tiles.length, `low ${low.tiles.length} vs default ${high.tiles.length}`).toBeLessThan(high.tiles.length)
  })

  it('takes low tiles at 1x for a 3x phone; default tiles at 2x', () => {
    expect(REPLICA_TILE_LOW_DENSITY).toBe(1)
    expect(REPLICA_TILE_DENSITY_MAX).toBe(2)
    expect([low.tiles[0].tile.w, low.tiles[0].tile.h]).toEqual([80, 40])
    expect([high.tiles[0].tile.w, high.tiles[0].tile.h]).toEqual([80 * REPLICA_TILE_DENSITY_MAX, 40 * REPLICA_TILE_DENSITY_MAX])
  })

  it('a low tile is smaller, and the window costs a fraction of the default window', () => {
    const average = (run: Run): number => run.bytes / Math.max(1, run.tiles.length)
    // At 80x40 the JPEG overhead is a large share of the picture; the plan's real
    // saving is the fewer, slower rounds plus the smaller picture (measured 6.8x).
    expect(average(low), `low ${average(low)} B, default ${average(high)} B`).toBeLessThan(average(high))
    // Measured 6.8x on an idle Mac and 3.3x with other suites loading it; half is the floor.
    expect(low.bytes * 2, `low ${low.bytes} B, default ${high.bytes} B`).toBeLessThan(high.bytes)
  })

  it('a low round is spaced wider than a default round on the same page', () => {
    const gaps = (run: Run): number => {
      const id = run.tiles[0].tile.id
      const at = run.tiles.filter((one) => one.tile.id === id).map((one) => one.at)
      expect(at.length, 'at least two rounds of one node').toBeGreaterThan(1)
      return ((at.at(-1) as number) - (at[0] as number)) / (at.length - 1)
    }
    const lowGap = gaps(low)
    const highGap = gaps(high)
    // The exact 1500/400 spacing is proved on a fake clock (replica-data-pump.test.ts);
    // real Chrome carries capture time and machine load on top of both.
    expect(lowGap, `low gap ${lowGap} ms, default gap ${highGap} ms`).toBeGreaterThan(highGap * 1.5)
    expect(REPLICA_TILE_MS).toBeLessThan(REPLICA_TILE_LOW_MS)
  })
})
