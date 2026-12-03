// THE PHONE'S LAYOUT VIEW AGAINST A REAL CARD, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// A real card Chrome (HeadlessInstance) behind the real route; a second Chrome as the phone (390x844 @2, touch)
// running the real run (WebGL view, finger, keyboard, video decoders) from tests/support/layout-phone-fixture.ts.
// Driven with CDP touch and text on the PHONE's tab, as a person would; timed on the phone page's own clock.
// Measured: fidelity of the phone's canvas against the card's own screenshot, tap → drawn, typing → drawn, a drag
// predicted locally and confirmed, ROI video decoded and drawn, bytes while idle, and the picture fallback on a
// payment page. Every number is printed for the report.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCastEncoder } from '../src/main/cast-encoder'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { launchBrowser, type Browser, type Tab } from './support/chrome-driver'
import { encoderChrome } from './support/encoder-chrome'
import { BENCH_PAGE } from './support/layout-bench-page'
import { FIXTURE_HTML, rampPng } from './support/layout-fixture-page'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-phone'
const PHONE = { width: 390, height: 844, mobile: true }
const HEAD = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:16px sans-serif}</style>'

/** Mean absolute difference over RGB, as % of 255, of two PNGs of the same size (run in a page). */
const MEAN_DIFF = `async (aB64, bB64) => {
  const load = async (b64) => { const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([u8], { type: 'image/png' })); const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
    return { w: bmp.width, h: bmp.height, d: g.getImageData(0, 0, bmp.width, bmp.height).data } }
  const A = await load(aB64), B = await load(bB64)
  const w = Math.min(A.w, B.w), h = Math.min(A.h, B.h)
  let sum = 0, over = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * A.w + x) * 4, j = (y * B.w + x) * 4
    const d = (Math.abs(A.d[i] - B.d[j]) + Math.abs(A.d[i+1] - B.d[j+1]) + Math.abs(A.d[i+2] - B.d[j+2])) / 3; sum += d; if (d > 16) over++ }
  return { mean: Math.round(sum / (w * h) / 255 * 10000) / 100, over16: Math.round(over / (w * h) * 10000) / 100, size: [A.w, A.h, B.w, B.h] }
}`

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(25)
  }
}
const q = (list: number[], p: number): number => {
  const s = [...list].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN
}
const summary = (list: number[]): { n: number; p50: number; p95: number } => ({ n: list.length, p50: q(list, 0.5), p95: q(list, 0.95) })

interface Stats {
  tap: number[]
  tapField: number[]
  type: number[]
  dragLocal: number[]
  dragConfirmed: number[]
  roiDecode: number[]
  roiDraw: number[]
  applyMs: number[]
  bytes: Record<string, number>
  lists: number
  deltas: number
  zoom: number
}

describe.skipIf(!enabled)('the phone layout view against a real card, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-phone-'))
  const pages: Record<string, string> = {}
  let server: http.Server
  let origin = ''
  let port = 0
  let instance: HeadlessInstance
  let route: ReplicaRoute
  let browser: Browser
  let phone: Tab
  let encoder: Awaited<ReturnType<typeof encoderChrome>>
  let bundle = ''
  const report: Record<string, unknown> = {}

  beforeAll(async () => {
    bundle = (await build({ entryPoints: ['tests/support/layout-phone-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].text
    server = http.createServer((request, response) => {
      const name = (request.url ?? '').replace(/^\//, '').split('?')[0]
      if (name === 'ramp.png') return void response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(rampPng())
      if (name === 'phone.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
      const body = pages[name]
      if (body === undefined) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body)
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    origin = `http://127.0.0.1:${port}`
    Object.assign(pages, {
      phone: `${HEAD}<style>#stage{position:relative;width:390px;height:844px;overflow:hidden}</style><div id="stage"></div><script src="/phone.js"></script>`,
      fixture: FIXTURE_HTML,
      bench: BENCH_PAGE,
      blank: `${HEAD}<p>waiting</p>`,
      encoder: `${HEAD}<title>encoder</title>`,
      button: `${HEAD}<button style="position:fixed;inset:0;width:100%;height:100%;background:#c00;border:0;color:#fff;font:40px sans-serif" ontouchend="this.style.background='#0a0'">tap</button>`,
      roi: `${HEAD}<h1 style="margin:0;height:60px">ROI</h1><iframe src="http://localhost:${port}/button" style="display:block;border:0;width:300px;height:150px"></iframe>
        <canvas id="c" width="200" height="100" style="display:block"></canvas><script>let on=false;window.spin=(y)=>{on=y};const g=document.getElementById('c').getContext('2d');let t=0;
        (function d(){if(on){t++;g.fillStyle='hsl('+(t*7%360)+',80%,50%)';g.fillRect(0,0,200,100)}requestAnimationFrame(d)})();</script>`,
      checkout: `${HEAD}<h1>Checkout</h1><p>Total 12.00</p>`
    })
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
      tabs: [{ id: 'tab-a', url: `${origin}/blank`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    browser = await launchBrowser()
    phone = await browser.open(PHONE)
  }, 90_000)

  afterAll(async () => {
    // eslint-disable-next-line no-console -- the measured numbers, for the report
    console.info(`LAYOUT-PHONE-REPORT ${JSON.stringify(report)}`)
    route?.shutdown()
    await browser?.close()
    await instance?.stop()
    encoder?.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const stats = (): Promise<Stats> => phone.evaluate<Stats>('layout.stats()')
  const startOn = async (page: string): Promise<void> => {
    await phone.goto(`${origin}/phone`)
    await phone.evaluate(`layout.start(${JSON.stringify(CARD)}, 'tok')`)
    await phone.until(`layout.phase().kind === 'native'`, 'the phone draws the card')
    await instance.navigate(`${origin}/${page}`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', `${page} loads`)
  }
  const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0): Promise<void> => {
    await phone.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
  }
  const tapAt = async (x: number, y: number): Promise<void> => {
    await touch('touchStart', x, y)
    await sleep(40)
    await touch('touchEnd')
  }

  it('fidelity: the phone canvas against the card own screenshot, at scroll 0 and scrolled', async () => {
    await startOn('fixture')
    await phone.until(`layout.texts().includes('Card with a shadow')`, 'the fixture is drawn')
    await sleep(1500)
    const fidelity = async (): Promise<{ mean: number; over16: number; size: number[] }> => {
      const truth = (await instance.replicaTarget()!.send('Page.captureScreenshot', { format: 'png' })) as { data: string }
      const drawn = await phone.evaluate<string>('layout.snapshotPng()')
      return phone.evaluate(`(${MEAN_DIFF})(${JSON.stringify(truth.data)}, ${JSON.stringify(drawn)})`)
    }
    const top = await fidelity()
    await instance.evaluate('window.scrollTo(0, 900)')
    await phone.until(`layout.stats().scrollY >= 0 && (layout.scrollTo(900), true)`, 'scroll the phone')
    await sleep(800)
    await phone.evaluate('layout.scrollTo(900)')
    const scrolled = await fidelity()
    const s = await stats()
    report.fidelity = { top, scrolled, zoom: s.zoom, listBytes: s.bytes.list, imgBytes: s.bytes.img }
    expect(s.zoom).toBe(1)
    expect(top.size.slice(0, 2)).toEqual(top.size.slice(2))
    expect(top.mean).toBeLessThan(2.5)
    expect(scrolled.mean).toBeLessThan(3)
  }, 90_000)

  it('tap → drawn and typing → drawn on the phone clock; idle costs nothing', async () => {
    await startOn('bench')
    await phone.until(`layout.texts().includes('count 0')`, 'the bench is drawn')
    for (let i = 1; i <= 10; i += 1) {
      const box = (await phone.evaluate<number[]>(`layout.boxOf('count ${i - 1}')`))!
      await tapAt(box[0] + 10, box[1] + 10)
      await phone.until(`layout.texts().includes('count ${i}')`, `tap ${i} drawn`)
      await sleep(60)
    }
    const field = (await phone.evaluate<number[]>(`layout.boxOfHint('t')`))!
    await tapAt(field[0] + 20, field[1] + 10)
    await phone.until(`document.activeElement && document.activeElement.tagName === 'TEXTAREA'`, 'the phone keyboard opens')
    let typed = ''
    for (const ch of 'hello') {
      typed += ch
      await phone.cdp.send('Input.insertText', { text: ch })
      await phone.until(`layout.texts().includes(${JSON.stringify(typed)})`, `"${typed}" drawn`)
    }
    await sleep(1500)
    const before = await phone.evaluate<number>('layout.wire()')
    await sleep(3000)
    const idle = ((await phone.evaluate<number>('layout.wire()')) - before) / 3
    const s = await stats()
    report.tap = summary(s.tap)
    report.type = summary(s.type)
    report.idleBytesPerS = idle
    report.applyMs = summary(s.applyMs)
    expect(s.tap.length).toBeGreaterThanOrEqual(8)
    expect(q(s.tap, 0.5)).toBeLessThan(300)
    expect(s.type.length).toBeGreaterThanOrEqual(4)
    expect(idle).toBeLessThan(50)
  }, 90_000)

  it('a slider drag: predicted locally on the next frame, confirmed by the Mac, replayed trusted', async () => {
    await startOn('bench')
    await phone.until(`layout.boxOfHint('d') !== null`, 'the slider is drawn')
    await instance.evaluate('events.length = 0')
    const h = (await phone.evaluate<number[]>(`layout.boxOfHint('d')`))!
    const [x0, y] = [h[0] + 20, h[1] + 20]
    const wireBefore = await phone.evaluate<number>('layout.wire()')
    const t0 = Date.now()
    await touch('touchStart', x0, y)
    for (let i = 1; i <= 40; i += 1) {
      await touch('touchMove', x0 + i * 6, y)
      await sleep(16)
    }
    await touch('touchEnd')
    const dragS = (Date.now() - t0) / 1000
    await until(async () => ((await instance.evaluate(`document.getElementById('pos').textContent`)) as string) !== 'pos 0', 'the Mac slider moved')
    await sleep(500)
    const events = (await instance.evaluate('events')) as { trusted: boolean; kind: string; type: string }[]
    const s = await stats()
    report.drag = {
      predictedDrawn: summary(s.dragLocal),
      confirmedAge: summary(s.dragConfirmed),
      macEvents: events.filter((e) => e.type === 'pointermove').length,
      trusted: events.every((e) => e.trusted),
      kinds: [...new Set(events.map((e) => e.kind))],
      bytesPerS: Math.round(((await phone.evaluate<number>('layout.wire()')) - wireBefore) / dragS)
    }
    expect(events.length).toBeGreaterThan(20)
    expect(events.every((e) => e.trusted)).toBe(true)
    expect(s.dragLocal.length).toBeGreaterThan(10)
  }, 90_000)

  it('ROI video: decoded and drawn in the scene, and what it costs while animating', async () => {
    await startOn('roi')
    await phone.until(`layout.texts().includes('ROI')`, 'the ROI page is drawn')
    await instance.evaluate('spin(true)')
    const firstAt = Date.now()
    await phone.until('layout.stats().roiDraw.length > 0', 'the first ROI frame is drawn', 30_000)
    report.roiFirstFrameMs = Date.now() - firstAt
    const wireBefore = await phone.evaluate<number>('layout.wire()')
    await sleep(3000)
    const animBytes = ((await phone.evaluate<number>('layout.wire()')) - wireBefore) / 3
    await instance.evaluate('spin(false)')
    const s = await stats()
    report.roi = { decodeMs: summary(s.roiDecode), drawAgeMs: summary(s.roiDraw), animatingBytesPerS: Math.round(animBytes), videoBytes: s.bytes.video }
    expect(s.roiDraw.length).toBeGreaterThan(5)
  }, 90_000)

  it('a card field appearing turns the phone to the picture', async () => {
    await startOn('checkout')
    await phone.until(`layout.texts().includes('Checkout')`, 'checkout drawn')
    await instance.evaluate(`(() => { const f = document.createElement('input'); f.autocomplete = 'cc-number'; document.body.append(f); })()`)
    await phone.until(`layout.phase().kind === 'picture'`, 'the picture')
    const phases = await phone.evaluate<string[]>('layout.phases()')
    report.paymentPhases = phases
    expect(phases.at(-1)).toBe('picture:page')
  }, 60_000)
})
