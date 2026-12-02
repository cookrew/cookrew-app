// TILES END TO END IN REAL CHROME: A CARD WITH ANOTHER SITE'S FRAME, A PHONE THAT PAINTS IT.
//
// Opt-in (COOKREW_REAL_CHROME_TEST=1). The card is a HeadlessInstance at a
// phone's layout viewport showing a page from 127.0.0.1 that embeds a frame
// from `localhost` (another site: Chrome puts it in a process of its own, out
// of the recorder's reach), a canvas, and a same-origin frame. The Mac side is
// the real recorder, pump and route on a real WebSocket. The phone is a second
// Chrome running the console's own replica run (tests/support/replica-tile-fixture.ts)
// under the console's policy, fed what the Mac's socket said; what the phone
// sends back is forwarded to the Mac. Every claim is read from where it
// happens: the tile's JPEG, the phone's pixels, and the frame's own listeners
// (each event's isTrusted, as the frame itself saw it).
//
// The card's viewport is a 3x phone's: tiles come at 2x (REPLICA_TILE_DENSITY_MAX).
// The phone's socket says it will tell when its copy is drawn (`native=1`), and
// the card page takes no screenshot until its `rnative` reaches the Mac.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { REPLICA_DRAG_STEPS } from '../src/main/replica/replica-drag'
import { REPLICA_TILE_DENSITY_MAX, REPLICA_TILE_MS, REPLICA_TILE_QUALITY } from '../src/main/replica/replica-tiles'
import { joinSnapshot, type ReplicaDown, type ReplicaIntent, type ReplicaSnapshot, type ReplicaTile } from '../src/shared/replica-wire'
import { launchBrowser, type Browser, type Tab } from './support/chrome-driver'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore plain JS: the console host's own header writer
import { consolePolicy } from '../scripts/console-host-files.mjs'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const PHONE = { width: 390, height: 844, mobile: true }
const CARD = 'card-1'
/** A 3x phone's screen; its tiles come at 2x. */
const PHONE_SCALE = 3
const D = REPLICA_TILE_DENSITY_MAX

/** The other site's frame: red on the left, blue on the right, a counter that keeps its picture changing, and listeners that tell the parent what reached them. */
const INNER = `<!doctype html><style>html,body{margin:0;height:100%}#l,#r{position:absolute;top:0;width:50%;height:100%}#l{left:0;background:#f00}#r{right:0;background:#00f}#n{position:absolute;left:4px;top:4px;font:10px monospace;color:#fff}</style>
<div id="l"></div><div id="r"></div><div id="n">0</div>
<script>
let n = 0; setInterval(() => { document.getElementById('n').textContent = String(++n) }, 100)
let seq = 0
for (const type of ['mousedown', 'mousemove', 'mouseup', 'click']) addEventListener(type, (e) => parent.postMessage({ k: 'inner', seq: ++seq, type, x: e.clientX, y: e.clientY, trusted: e.isTrusted, buttons: e.buttons }, '*'))
</script>`

const outer = (port: number): string => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tiles</title>
<style>body{margin:0}#xframe{display:block;border:0;width:300px;height:200px;margin:60px 0 0 20px}#chart{display:block;width:120px;height:80px;margin:20px}#same{display:block;border:0;width:100px;height:60px}#tail{height:3000px}</style>
<iframe id="xframe" src="http://localhost:${port}/inner"></iframe>
<canvas id="chart" width="120" height="80"></canvas>
<div id="mark" data-cookrew-roi="1" style="width:80px;height:40px;background:#a0f"></div>
<video id="clip" width="80" height="40" style="display:block;background:#fa0"></video>
<div id="tail"></div>
<script>
window.log = []
addEventListener('message', (e) => { if (e.data && e.data.k === 'inner') log.push(e.data) })
const g = document.getElementById('chart').getContext('2d'); g.fillStyle = '#0a0'; g.fillRect(0, 0, 120, 80)
</script>`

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

interface SnapNode {
  readonly id?: number
  readonly tagName?: string
  readonly attributes?: Record<string, unknown>
  readonly childNodes?: readonly SnapNode[]
}

/** Each element's rrweb id by its DOM id, read from the snapshot the phone was sent. */
function idsOf(snapshot: string): Map<string, number> {
  const events = JSON.parse(snapshot) as { type: number; data: { node?: SnapNode } }[]
  const ids = new Map<string, number>()
  const walk = (node: SnapNode): void => {
    const domId = node.attributes?.id
    if (typeof domId === 'string' && typeof node.id === 'number') ids.set(domId, node.id)
    // rrweb keeps a blocked element (a canvas) with its size only, not its id attribute: found by its tag.
    if ((node.tagName === 'canvas' || node.tagName === 'video') && typeof node.id === 'number') ids.set(node.tagName, node.id)
    for (const child of node.childNodes ?? []) walk(child)
  }
  const full = events.find((event) => event.type === 2)?.data.node
  if (full) walk(full)
  return ids
}

/** A JPEG's own size, from its frame header (SOF0..SOF2). */
function jpegSize(base64: string): { width: number; height: number } {
  const bytes = Buffer.from(base64, 'base64')
  let at = 2
  while (at < bytes.length) {
    const marker = bytes[at + 1] as number
    const length = bytes.readUInt16BE(at + 2)
    if (marker >= 0xc0 && marker <= 0xc2) return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) }
    at += 2 + length
  }
  throw new Error('no frame header')
}

type Rgb = [number, number, number]
const reddish = ([r, g, b]: Rgb): boolean => r > 200 && g < 60 && b < 60
const bluish = ([r, g, b]: Rgb): boolean => r < 60 && g < 60 && b > 200
const greenish = ([r, g, b]: Rgb): boolean => r < 60 && g > 130 && b < 60

describe.skipIf(!enabled)('tiles in real Chrome: another site’s frame, painted on the phone and pressed through it', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-tiles-'))
  let server: http.Server
  let port = 0
  let instance: HeadlessInstance
  let route: ReplicaRoute
  let browser: Browser
  let phone: Tab
  let socket: WebSocket
  const said: ReplicaDown[] = []
  let forwarding: Promise<unknown> = Promise.resolve()
  let captures = 0
  let ids = new Map<string, number>()
  let gen = 0
  /** Screenshots the card page took before the phone said its copy was drawn. */
  let capturesBeforeNative = -1

  /** Colours at fractions of a picture, read by a real decoder (the card's Chrome; the picture is only data). */
  const colours = (data: string, type: string, points: readonly [number, number][]): Promise<{ w: number; h: number; at: Rgb[] }> =>
    instance.evaluate(`new Promise((ok, fail) => { const i = new Image(); i.onerror = () => fail(new Error('undecodable')); i.onload = () => {
      const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0)
      ok({ w: i.width, h: i.height, at: ${JSON.stringify(points)}.map(([fx, fy]) => Array.from(g.getImageData(Math.floor(fx * (i.width - 1)), Math.floor(fy * (i.height - 1)), 1, 1).data.slice(0, 3))) }) }
      i.src = 'data:${type};base64,${data}' })`) as Promise<{ w: number; h: number; at: Rgb[] }>

  const tilesOf = (id: number | undefined): ReplicaTile[] => said.filter((m): m is ReplicaTile => m.t === 'rtile' && m.id === id && m.gen === gen)
  const intentsSent = async (): Promise<ReplicaIntent[]> => ((await phone.evaluate<unknown[]>('tiles.sent()')) as ReplicaIntent[]).filter((m) => m.t === 'rintent')
  type FrameEvent = { seq: number; type: string; x: number; y: number; trusted: boolean; buttons: number }
  /** What the frame heard, numbered by the frame. Never cleared: its reports can reach the page late, under load. */
  const frameLog = (): Promise<FrameEvent[]> => instance.evaluate('log') as Promise<FrameEvent[]>
  const mark = async (): Promise<number> => (await frameLog()).length
  const since = async (start: number): Promise<FrameEvent[]> => (await frameLog()).slice(start)
  /** The intents the phone sent since `before`, once it sent one. */
  const fresh = async (before: number, why: string, ms: number): Promise<ReplicaIntent[]> =>
    (await until(async () => {
      const sent = (await intentsSent()).slice(before)
      return sent.length > 0 ? sent : null
    }, why, ms)) as ReplicaIntent[]
  /** What the frame heard since `start`, once it heard a `type`. */
  const heard = async (start: number, type: string, why: string): Promise<FrameEvent[]> =>
    (await until(async () => {
      const seen = await since(start)
      return seen.some((event) => event.type === type) ? seen : null
    }, why)) as FrameEvent[]

  beforeAll(async () => {
    const fixture = (await build({ entryPoints: ['tests/support/replica-tile-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife', loader: { '.css': 'empty' } })).outputFiles[0].contents
    const policy = consolePolicy({ api: 'https://api.cookrew.dev' }) as string
    server = http.createServer((request, response) => {
      const url = request.url ?? '/'
      const html = (body: string, headers: Record<string, string> = {}) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body)
      if (url === '/inner') return html(INNER)
      if (url === '/card') return html(outer(port))
      if (url === '/tile.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(fixture)
      if (url === '/phone') {
        return html(
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}#stage{position:absolute;left:0;top:0;width:390px;height:844px}</style><div id="stage"></div><script src="/tile.js"></script>',
          { 'content-security-policy': policy }
        )
      }
      response.writeHead(404).end()
    })
    route = createReplicaRoute({ getInstance: async () => instance, enabled: () => true, paired: (token) => token === 'tok', replicaOn: () => true, hub: { lingerMs: 0 } })
    server.on('upgrade', dispatchUpgrade(route, (_request, s) => s.destroy()))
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
    await until(async () => (await instance.evaluate(`document.getElementById('xframe').getBoundingClientRect().width`)) === 300, 'the frame is laid out')
    // Count the card page's screenshots: the pump must take none once nobody watches.
    const cdp = instance.replicaTarget()
    if (!cdp) throw new Error('the card has no page')
    const send = cdp.send.bind(cdp)
    cdp.send = (method, params) => {
      if (method === 'Page.captureScreenshot') captures += 1
      return send(method, params)
    }

    browser = await launchBrowser()
    phone = await browser.open(PHONE)
    await phone.goto(`http://127.0.0.1:${port}/phone`)
    await phone.until('window.tiles && tiles.ready()', 'the phone’s replica run is up')

    socket = new WebSocket(`ws://127.0.0.1:${port}/api/browser/${CARD}/replica?token=tok&native=1`)
    socket.addEventListener('message', (event) => {
      const text = String(event.data)
      said.push(JSON.parse(text) as ReplicaDown)
      // In order, as the line would hand them to the phone.
      forwarding = forwarding.then(() => phone.evaluate(`tiles.take(${JSON.stringify(text)})`)).catch(() => undefined)
    })
    const snapshotFor = (g: number): string | null => joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === g), g)
    const latest = (): number => Math.max(0, ...said.filter((m) => m.t === 'rhello').map((m) => m.gen))
    gen = await until(() => (latest() > 0 && snapshotFor(latest()) ? latest() : 0), 'the snapshot arrives')
    ids = idsOf(snapshotFor(gen) as string)
    await phone.until(`tiles.phase().kind === 'native'`, 'the phone draws the copy')
    // The phone's rnative is held back a few pump rounds: until the Mac hears it, no tile round runs.
    const native = await until(async () => ((await phone.evaluate<unknown[]>('tiles.sent()')) as { t: string; gen?: number }[]).find((m) => m.t === 'rnative' && m.gen === gen), 'the phone says its copy is drawn')
    await sleep(REPLICA_TILE_MS * 3)
    capturesBeforeNative = captures
    socket.send(JSON.stringify(native))
  }, 90_000)

  afterAll(async () => {
    socket?.close()
    route?.shutdown()
    await browser?.close()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('no screenshot is taken before the phone says its copy is drawn', () => {
    expect(capturesBeforeNative).toBe(0)
  })

  it('the Mac sends a tile of the other site’s frame at 2x its CSS size for a 3x phone, with its real pixels, and of the canvas, the video and the marked element; none of the same-origin frame', async () => {
    expect(ids.get('xframe')).toBeGreaterThan(0)
    const frameTile = await until(() => tilesOf(ids.get('xframe'))[0], 'a tile of the frame arrives')
    expect([frameTile.w, frameTile.h]).toEqual([300 * D, 200 * D])
    expect(jpegSize(frameTile.data)).toEqual({ width: 300 * D, height: 200 * D })
    const frame = await colours(frameTile.data, 'image/jpeg', [
      [0.1, 0.6],
      [0.9, 0.6]
    ])
    expect(reddish(frame.at[0] as Rgb), `left ${frame.at[0]}`).toBe(true)
    expect(bluish(frame.at[1] as Rgb), `right ${frame.at[1]}`).toBe(true)

    const chartTile = await until(() => tilesOf(ids.get('canvas'))[0], 'a tile of the canvas arrives')
    expect(jpegSize(chartTile.data)).toEqual({ width: 120 * D, height: 80 * D })
    expect(greenish((await colours(chartTile.data, 'image/jpeg', [[0.5, 0.5]])).at[0] as Rgb)).toBe(true)

    // The page's own marker, and a video: ROI nodes too (tile-script.ts).
    const markTile = await until(() => tilesOf(ids.get('mark'))[0], 'a tile of the marked element arrives')
    expect(jpegSize(markTile.data)).toEqual({ width: 80 * D, height: 40 * D })
    const [r, g, b] = (await colours(markTile.data, 'image/jpeg', [[0.5, 0.5]])).at[0] as Rgb
    expect(r > 140 && g < 60 && b > 200, `marker ${[r, g, b]}`).toBe(true)
    const videoTile = await until(() => tilesOf(ids.get('video'))[0], 'a tile of the video arrives')
    expect(jpegSize(videoTile.data)).toEqual({ width: 80 * D, height: 40 * D })

    // The frame's picture keeps changing (its counter): it keeps coming, at the pump's pace.
    // The canvas does not change: the phone already has it, and it is not sent again.
    const before = tilesOf(ids.get('xframe')).length
    const charts = tilesOf(ids.get('canvas')).length
    await sleep(REPLICA_TILE_MS * 4)
    expect(tilesOf(ids.get('xframe')).length).toBeGreaterThan(before)
    expect(tilesOf(ids.get('canvas')).length).toBe(charts)
    // A page with a same-origin child frame is picture-only (closed-root-guard.ts · frame origin), so a drawn
    // copy has none: this page carries only the cross-origin frame and the ROIs, and that frame is tiled.
    expect(ids.has('same')).toBe(false)
  }, 60_000)

  it('a 2x tile at the dense quality costs about what a 1x tile at the usual quality does (the frame’s box)', async () => {
    const frameTile = tilesOf(ids.get('xframe')).at(-1) as ReplicaTile
    const cdp = instance.replicaTarget()
    if (!cdp) throw new Error('the card has no page')
    const box = (await instance.evaluate(`(() => { const r = document.getElementById('xframe').getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height } })()`)) as { x: number; y: number; width: number; height: number }
    const oneX = (await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: REPLICA_TILE_QUALITY, clip: { ...box, scale: 1 / PHONE_SCALE }, captureBeyondViewport: false, fromSurface: true })) as { data: string }
    expect(jpegSize(oneX.data)).toEqual({ width: 300, height: 200 })
    const dense = Buffer.from(frameTile.data, 'base64').length
    const plain = Buffer.from(oneX.data, 'base64').length
    // Four times the pixels; the quality step keeps it well under four times the bytes.
    expect(dense / plain, `2x q50 ${dense} B, 1x q60 ${plain} B`).toBeLessThan(3)
  }, 60_000)

  it('the phone paints each tile as its own element’s background, 100% 100%, and the frame’s pixels show through on screen', async () => {
    const look = await phone.until<{ tag: string; image: string; size: string; origin: string; pointer: string; box: { x: number; y: number; width: number; height: number } }>(
      `(() => { const l = tiles.look('#xframe'); return l && l.image.startsWith('url("blob:') ? l : null })()`,
      'the frame’s placeholder is painted'
    )
    expect(look).toMatchObject({ tag: 'iframe', size: '100% 100%', origin: 'border-box', pointer: 'none' })
    expect([look.box.width, look.box.height]).toEqual([300, 200])
    const chart = await phone.until<{ size: string }>(`(() => { const l = tiles.look('canvas'); return l && l.image.startsWith('url("blob:') ? l : null })()`, 'the canvas is painted')
    expect(chart.size).toBe('100% 100%')
    await sleep(300)
    const shot = await phone.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { ...look.box, scale: 1 } })
    const seen = await colours(shot.data, 'image/png', [
      [0.1, 0.6],
      [0.9, 0.6]
    ])
    expect(reddish(seen.at[0] as Rgb), `left ${seen.at[0]}`).toBe(true)
    expect(bluish(seen.at[1] as Rgb), `right ${seen.at[1]}`).toBe(true)
  }, 60_000)

  it('a tap at (0.5, 0.5) of the frame is a trusted press at the centre of the frame’s box, as the frame itself sees it', async () => {
    const start = await mark()
    socket.send(JSON.stringify({ t: 'rintent', gen, aid: 1001, kind: 'tap', id: ids.get('xframe'), fx: 0.5, fy: 0.5 }))
    const log = await heard(start, 'click', 'the frame heard a click')
    expect(log.find((event) => event.type === 'mousedown')).toMatchObject({ trusted: true, x: 150, y: 100 })
    expect(log.find((event) => event.type === 'click')).toMatchObject({ trusted: true, x: 150, y: 100 })
  }, 60_000)

  it('a finger on the phone’s painted frame: its touch tap becomes the fractions, and the frame is pressed there for real', async () => {
    const start = await mark()
    const look = (await phone.evaluate(`tiles.look('#xframe')`)) as { box: { x: number; y: number; width: number; height: number } }
    const x = look.box.x + look.box.width * 0.25
    const y = look.box.y + look.box.height * 0.75
    const before = (await intentsSent()).length
    await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const sent = await fresh(before, 'the phone sent the tap', 10_000)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ kind: 'tap', id: ids.get('xframe'), fx: 0.25, fy: 0.75 })
    socket.send(JSON.stringify(sent[0]))
    const log = await heard(start, 'click', 'the frame heard the phone’s tap')
    expect(log.find((event) => event.type === 'mousedown')).toMatchObject({ trusted: true, x: 75, y: 150 })
  }, 60_000)

  it('a drag across the phone’s painted frame is a trusted drag across the real frame: pressed, moved with the button held, released', async () => {
    const start = await mark()
    const look = (await phone.evaluate(`tiles.look('#xframe')`)) as { box: { x: number; y: number; width: number; height: number } }
    const y = look.box.y + look.box.height * 0.5
    const at = (f: number): number => look.box.x + look.box.width * f
    const before = (await intentsSent()).length
    await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at(0.1), y }] })
    for (const f of [0.3, 0.5, 0.7, 0.9]) {
      await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at(f), y }] })
      await sleep(30)
    }
    await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const sent = await fresh(before, 'the phone sent the drag', 10_000)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ kind: 'drag', id: ids.get('xframe'), fx: 0.1, fy: 0.5, tx: 0.9, ty: 0.5 })
    socket.send(JSON.stringify(sent[0]))
    const log = await heard(start, 'mouseup', 'the frame heard the release')
    const said = log.map((e) => `${e.type}:${e.x},${e.y}:${e.buttons}:${e.trusted}`).join(' ')
    const held = log.filter((event) => event.type === 'mousemove' && event.buttons === 1)
    expect(log.find((event) => event.type === 'mousedown'), said).toMatchObject({ trusted: true, x: 30, y: 100 })
    expect(held.length, said).toBe(REPLICA_DRAG_STEPS)
    expect(held.every((event) => event.trusted)).toBe(true)
    expect(held.map((event) => event.x).every((x, k, xs) => k === 0 || x >= (xs[k - 1] as number))).toBe(true)
    expect(log.find((event) => event.type === 'mouseup')).toMatchObject({ trusted: true, x: 270, y: 100 })
  }, 60_000)

  it('a frame partly off the card’s screen gets no tile; when the phone leaves, the card page takes no screenshot at all', async () => {
    await instance.evaluate('scrollTo(0, 200)')
    await sleep(REPLICA_TILE_MS * 2)
    const offScreen = tilesOf(ids.get('xframe')).length
    await sleep(REPLICA_TILE_MS * 4)
    expect(tilesOf(ids.get('xframe')).length).toBe(offScreen)
    await instance.evaluate('scrollTo(0, 0)')
    await until(() => tilesOf(ids.get('xframe')).length > offScreen, 'back on screen, its tiles come again')

    socket.close()
    await until(() => route.activeCount() === 0, 'the phone is gone')
    await sleep(REPLICA_TILE_MS)
    const after = captures
    await sleep(REPLICA_TILE_MS * 4)
    expect(captures).toBe(after)
  }, 60_000)
})
