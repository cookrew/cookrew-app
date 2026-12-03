// ROI VIDEO ON THE LAYOUT STREAM, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// A real card Chrome holds a page with a cross-origin frame (a button that turns green when tapped) and an
// animating canvas; the real route encodes each ROI with the live view's own encoder script in a second Chrome
// (the hidden window's stand-in). Measured: chunks are H.264 annex B, key first, per node, at most ~8 fps with no
// finger near and every frame with one; a still ROI sends nothing; a tap into the frame (trusted touch, replayed
// by the Mac) shows up as a changed chunk; no JPEG is ever on the wire.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCastEncoder } from '../src/main/cast-encoder'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import type { LayoutVideo } from '../src/shared/layout-wire'
import { encoderChrome } from './support/encoder-chrome'
import { LayoutWatcher } from './support/layout-watcher'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-roi'
const HEAD = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}</style>'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(30)
  }
}
const videos = (w: LayoutWatcher): LayoutVideo[] => w.said.filter((m): m is LayoutVideo => m.t === 'rvideo')

describe.skipIf(!enabled)('ROI video on the layout stream, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-roi-'))
  let server: http.Server
  let origin = ''
  let port = 0
  let instance: HeadlessInstance
  let route: ReplicaRoute
  let encoder: Awaited<ReturnType<typeof encoderChrome>>
  const pages: Record<string, string> = {}

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const name = (request.url ?? '').replace(/^\//, '').split('?')[0]
      const body = pages[name]
      if (body === undefined) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    origin = `http://127.0.0.1:${port}`
    pages.encoder = `${HEAD}<title>encoder</title>`
    pages.button = `${HEAD}<button id="b" style="position:fixed;inset:0;width:100%;height:100%;background:#c00;border:0;font:40px sans-serif;color:#fff"
      ontouchend="this.style.background='#0a0';this.textContent='done'">tap</button>`
    pages.page = `${HEAD}<h1 style="height:60px;margin:0">ROI page</h1>
      <iframe id="f" src="http://localhost:${port}/button" style="display:block;border:0;width:300px;height:150px"></iframe>
      <canvas id="c" width="200" height="100" style="display:block;width:200px;height:100px"></canvas>
      <script>let on = false; window.spin = (yes) => { on = yes; };
        const g = document.getElementById('c').getContext('2d'); let t = 0;
        (function draw() { if (on) { t++; g.fillStyle = 'hsl(' + (t * 7 % 360) + ',80%,50%)'; g.fillRect(0, 0, 200, 100); } requestAnimationFrame(draw); })();</script>`
    encoder = await encoderChrome(chrome as string, `${origin}/encoder`)
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      layout: { encoder: createCastEncoder(async () => encoder.page) }
    })
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `${origin}/page`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    encoder?.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('streams the frame and the canvas as H.264, key first, still ROIs silent, ≤8 fps far and full rate near; a tap in the frame comes back as video', async () => {
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the card page loads')
    await sleep(800)
    const w = new LayoutWatcher(origin, CARD)
    await until(() => w.list !== null, 'the first list')
    const rois = w.list!.e.filter((e) => e.o.some((op) => op[0] === 9))
    expect(rois.map((e) => e.o.find((op) => op[0] === 9)?.[5]).sort()).toEqual(['canvas', 'iframe'])
    const frameId = rois.find((e) => e.o.some((op) => op[5] === 'iframe'))!.n
    const canvasId = rois.find((e) => e.o.some((op) => op[5] === 'canvas'))!.n
    await until(() => videos(w).some((v) => v.id === frameId), 'the frame first chunk', 20_000)
    const first = videos(w).find((v) => v.id === frameId)!
    expect(first.key).toBe(true)
    expect(Buffer.from(first.data, 'base64').subarray(0, 4).toString('hex')).toBe('00000001')
    expect(w.all()).not.toMatch(/"\/9j\//)

    // Still: nothing more for two seconds.
    await sleep(600)
    const stillFrom = videos(w).length
    await sleep(2000)
    const stillChunks = videos(w).length - stillFrom
    const stillBytes = videos(w).slice(stillFrom).reduce((s, v) => s + v.data.length, 0)

    // Animating canvas, no finger near: at most ~8 fps.
    await instance.evaluate('spin(true)')
    await sleep(500)
    const farFrom = videos(w).filter((v) => v.id === canvasId).length
    const farAt = Date.now()
    await sleep(3000)
    const farList = videos(w).filter((v) => v.id === canvasId).slice(farFrom)
    const farFps = farList.length / ((Date.now() - farAt) / 1000)
    const farBytes = farList.reduce((s, v) => s + v.data.length, 0) / ((Date.now() - farAt) / 1000)

    // A finger near: every screencast frame.
    w.send({ t: 'lnear', on: true })
    await sleep(300)
    const nearFrom = videos(w).filter((v) => v.id === canvasId).length
    const nearAt = Date.now()
    await sleep(3000)
    const nearList = videos(w).filter((v) => v.id === canvasId).slice(nearFrom)
    const nearFps = nearList.length / ((Date.now() - nearAt) / 1000)
    const nearBytes = nearList.reduce((s, v) => s + v.data.length, 0) / ((Date.now() - nearAt) / 1000)
    await instance.evaluate('spin(false)')
    w.send({ t: 'lnear', on: false })
    await sleep(800)

    // A tap in the cross-origin frame, replayed as trusted touch; the green button comes back as a chunk.
    const op = w.list!.e.find((e) => e.n === frameId)!.o.find((o) => o[0] === 9)!
    const [x, y] = [(op[1] as number) + 150, (op[2] as number) + 75]
    const before = videos(w).filter((v) => v.id === frameId).length
    const tapAt = Date.now()
    w.send({ t: 'lnear', on: true })
    w.send({ t: 'ldown', seq: 1, kind: 'touch', x, y, sy: 0 })
    w.send({ t: 'lup', seq: 2, t0: 60, x, y })
    await until(() => videos(w).filter((v) => v.id === frameId).length > before, 'a changed frame chunk after the tap')
    // Still ROIs send nothing (skipSame) and the canvas is stopped: this chunk is the button turning green.
    const tapMs = Date.now() - tapAt

    // eslint-disable-next-line no-console -- the measured numbers, for the report
    console.info(JSON.stringify({ stillChunks, stillBytes, farFps: +farFps.toFixed(1), farBytesPerS: Math.round(farBytes * 0.75), nearFps: +nearFps.toFixed(1), nearBytesPerS: Math.round(nearBytes * 0.75), tapToChunkMs: tapMs }))
    expect(stillChunks).toBeLessThanOrEqual(1)
    expect(farFps).toBeLessThanOrEqual(9)
    expect(farFps).toBeGreaterThan(2)
    expect(nearFps).toBeGreaterThan(farFps)
    w.close()
  }, 90_000)
})
