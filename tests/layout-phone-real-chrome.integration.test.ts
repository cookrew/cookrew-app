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
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { CAST_CODEC } from '../src/shared/cast-video'
import { readLayoutList } from '../src/shared/layout-list-read'
import { LAYOUT_CHUNK, LAYOUT_LIST_MAX, readLayoutDown, type LayoutUpdate } from '../src/shared/layout-wire'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createCastEncoder } from '../src/main/cast-encoder'
import { loopbackDialer } from '../src/main/canvas-bridge'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { relayLineHeaders, sealProofHeaders } from '../src/main/seal-proof'
import { serveHttpStream } from '../src/main/seal2-serve-http'
import { createSocketBridge } from '../src/main/socket-bridge'
import { dialLoopbackSocket } from '../src/main/ws-client'
import { BridgeWebSocket, type BridgeStream } from '../src/renderer/src/path/bridge-socket'
import { sealedFetch, type SealedResponse } from '../src/shared/seal2/http'
import { runSeal2Link } from '../src/shared/seal2/http-link'
import { farLine } from './support/seal2-slow-line'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createLayoutRoute, dispatchUpgrade, type LayoutRoute } from '../src/main/layout/layout-route'
import { LayoutRoi } from '../src/main/layout/layout-roi'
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

async function* events(answer: SealedResponse): AsyncGenerator<{ type: string; data: unknown }> {
  const reader = answer.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const match = /^event: (\w+)\ndata: (.*)$/.exec(block)
        if (match) yield { type: match[1], data: JSON.parse(match[2]) }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/** The phone bridge's EventSource contract, carried by actual sealed HTTP streams. */
function sealedEvents(open: (signal: AbortSignal) => Promise<SealedResponse>): BridgeStream {
  const listeners = new Map<string, ((event: Event) => void)[]>()
  const controller = new AbortController()
  let closed = false
  const fire = (type: string, data = ''): void => {
    if (!closed) for (const listener of listeners.get(type) ?? []) listener(new MessageEvent(type, { data }))
  }
  void (async () => {
    try {
      const answer = await open(controller.signal)
      if (answer.status !== 200) throw new Error(`stream refused: ${answer.status}`)
      for await (const event of events(answer)) fire(event.type, JSON.stringify(event.data))
      if (!closed) fire('error')
    } catch {
      if (!closed) fire('error')
    }
  })()
  return {
    readyState: 1,
    addEventListener: (type, listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    close: () => { closed = true; controller.abort() }
  }
}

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
  resyncs: number
  zoom: number
}

describe.skipIf(!enabled)('the phone layout view against a real card, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-phone-'))
  const pages: Record<string, string> = {}
  let server: http.Server
  let origin = ''
  let port = 0
  let instance: HeadlessInstance
  let route: LayoutRoute
  let browser: Browser
  let phone: Tab
  let encoder: Awaited<ReturnType<typeof encoderChrome>>
  let bundle = ''
  let bridgeDetaches = 0
  const bridgeTraffic = { layoutChars: 0, video: 0 }
  const socketBridge = createSocketBridge({ dial: (options) => dialLoopbackSocket({
    ...options, port,
    onMessage: (text) => {
      if (text.startsWith('{"t":"lupd"')) bridgeTraffic.layoutChars += text.length
      if (text.startsWith('{"t":"rvideo"')) bridgeTraffic.video += 1
      options.onMessage(text)
    }
  }) })
  const mobileDeps = { pairingToken: 'tok', socketBridge } as unknown as MobileApiDeps
  const report: Record<string, unknown> = {}

  beforeAll(async () => {
    bundle = (await build({ entryPoints: ['tests/support/layout-phone-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].text
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost')
      if (url.pathname.startsWith('/api/socket-bridge')) {
        if (request.method === 'GET') response.on('close', () => { if (!response.writableEnded) bridgeDetaches += 1 })
        void handleMobileApi(request, response, url, mobileDeps).catch(() => response.destroy())
        return
      }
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
      checkout: `${HEAD}<h1>Checkout</h1><p>Total 12.00</p>`,
      stress: `${HEAD}<p id="tick" style="margin:0">tick 0</p><div id="rows"></div><script>
        const rows = document.getElementById('rows');
        for (let i = 0; i < 40; i += 1) { const p = document.createElement('p'); p.style.margin = '0'; p.textContent = 'row ' + i + ' ' + '0'.repeat(24); rows.append(p) }
        let n = 0;
        setInterval(() => {
          n += 1;
          document.getElementById('tick').textContent = 'tick ' + n;
          for (let i = 0; i < 40; i += 1) rows.children[i].textContent = 'row ' + i + ' ' + String(n + i).padStart(24, '0');
        }, 16);
      </script>`
    })
    encoder = await encoderChrome(chrome as string, `${origin}/encoder`)
    route = createLayoutRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      layoutOn: () => true,
      encoder: createCastEncoder(async () => encoder.page)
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

  it('a busy page keeps its order: updates already opening are not read as a lost sync', async () => {
    // 41 runs of text change every 16 ms. The Mac captures as fast as it can, and the phone opens each gzip
    // delta asynchronously: several updates are in flight at once. Before 2026-12-06 the second one was judged
    // against the last one DRAWN, so it read as a seq gap; three such false gaps in ten seconds turned the card
    // to the picture ("Lost sync"). This is the real route, the real socket and the real phone run.
    await startOn('stress')
    await phone.until(`layout.texts().some((t) => t.startsWith('tick '))`, 'the stress page is drawn')
    const before = await stats()
    await sleep(4000)
    const after = await stats()
    const phase = await phone.evaluate<{ kind: string }>('layout.phase()')
    report.stress = {
      resyncs: after.resyncs - before.resyncs,
      lists: after.lists - before.lists,
      deltas: after.deltas - before.deltas,
      phase: phase.kind
    }
    expect(after.deltas - before.deltas).toBeGreaterThan(30)
    expect(after.resyncs - before.resyncs).toBe(0)
    expect(phase.kind).toBe('native')
  }, 90_000)

  const hello = { t: 'lhello', v: 1, gen: 1, vw: 390, vh: 844, video: true }
  const roiList = { v: 1, vw: 390, vh: 844, dpr: 1, docW: 390, docH: 844, sx: 0, sy: 0, bg: '#fff', fonts: [], imgs: [], svgs: [], stick: [], e: [{ n: 7, o: [[9, 0, 0, 32, 32, 'img']] }] }
  const listPart = (gen: number, compressed: boolean) => ({
    t: 'lupd', kind: 'list', gen, seq: 1, echo: 0, part: 0, parts: 1,
    data: compressed ? gzipSync(JSON.stringify(roiList)).toString('base64') : JSON.stringify(roiList),
    ...(compressed ? { enc: 'gzip' } : {})
  })
  const startInjected = async (): Promise<void> => {
    await phone.goto(`${origin}/phone`)
    await phone.evaluate(`layout.start('fixture', '', true); layout.inject(${JSON.stringify(hello)}, ${JSON.stringify(listPart(1, false))})`)
    await phone.until('layout.phase().kind === "native"', 'initial list mounted')
  }

  it('draws a new-generation image ROI key that arrives while its list is opening', async () => {
    const data = await encoder.page.run<string>(`(async () => {
      const canvas = new OffscreenCanvas(32, 32);
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#d22'; ctx.fillRect(0, 0, 32, 32);
      const frame = new VideoFrame(canvas, { timestamp: 1000 });
      let data = '';
      const enc = new VideoEncoder({ output(chunk) { const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); data = btoa(String.fromCharCode(...bytes)); }, error(error) { throw error; } });
      enc.configure({ codec: ${JSON.stringify(CAST_CODEC)}, width: 32, height: 32, latencyMode: 'realtime', avc: { format: 'annexb' } });
      enc.encode(frame, { keyFrame: true }); frame.close(); await enc.flush(); enc.close(); return data;
    })()`)
    expect(data.length).toBeGreaterThan(0)
    await startInjected()
    const video = { t: 'rvideo', gen: 2, id: 7, seq: 1, w: 32, h: 32, key: true, rect: [0, 0, 32, 32], data }
    const later = { ...video, seq: 2, key: false }
    await phone.evaluate(`layout.holdInflate(); layout.inject(${JSON.stringify(listPart(2, true))}, ${JSON.stringify(video)}, ${JSON.stringify(later)});`)
    expect(await phone.evaluate('layout.stats().lists')).toBe(1)
    await phone.evaluate('layout.releaseInflate()')
    await phone.until('layout.stats().lists === 2', 'replacement list mounted')
    await phone.until('layout.stats().roiDraw.length === 1', 'the retained image ROI key draws', 3000)
    expect(await phone.evaluate('layout.sent().map(JSON.parse).filter(m => m.t === "lkeyframe")')).toEqual([{ t: 'lkeyframe', id: 7 }])
    const [r, g, b] = await phone.evaluate<number[]>(`(async () => {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + layout.snapshotPng())).blob());
      const c = new OffscreenCanvas(1, 1), ctx = c.getContext('2d');
      ctx.drawImage(image, 10, 10, 1, 1, 0, 0, 1, 1); image.close();
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    })()`)
    expect(r).toBeGreaterThan(150)
    expect(g).toBeLessThan(80)
    expect(b).toBeLessThan(80)
  }, 30_000)

  it.each(['job count', 'payload size'])('fails closed when stalled inflation exceeds the %s budget', async (budget) => {
    await startInjected()
    await phone.evaluate(`layout.holdInflate(); layout.inject(${JSON.stringify(listPart(2, true))});`)
    if (budget === 'job count') {
      await phone.evaluate(`for (let seq = 2; seq < 400; seq++) layout.inject({ t: 'lupd', kind: 'delta', gen: 2, seq, echo: 0, part: 0, parts: 1,
        data: JSON.stringify({ up: [], rm: [], ord: null, imgs: [], fonts: [], svgs: [], sy: seq }) });`)
    } else {
      // Valid JSON padded with whitespace; each update fits the wire, but the nine together exceed 16 Mi characters.
      await phone.evaluate(`(() => {
        const chunk = ${LAYOUT_CHUNK}, size = ${LAYOUT_LIST_MAX} / 4;
        const json = JSON.stringify({ up: [], rm: [], ord: null, imgs: [], fonts: [], svgs: [] }).padEnd(size, ' ');
        const parts = Math.ceil(size / chunk);
        for (let seq = 2; seq < 11; seq++) for (let part = 0; part < parts; part++)
          layout.inject({ t: 'lupd', kind: 'delta', gen: 2, seq, echo: 0, part, parts, data: json.slice(part * chunk, (part + 1) * chunk) });
      })()`)
    }
    const phase = await phone.evaluate('layout.phase()')
    await phone.evaluate('layout.releaseInflate()')
    expect(phase).toEqual({ kind: 'picture', reason: 'overflow' })
    expect(await phone.evaluate('document.querySelector("#stage canvas")')).toBeNull()
  }, 30_000)

  it('resumes sealed layout with live ROI, refuses an evicted cursor, then serves a complete fresh list', async () => {
    await phone.goto(`${origin}/phone`)
    await instance.navigate(`${origin}/roi`)
    const endpoint = '/api/socket-bridge'
    const openPath = `${endpoint}?v=2&path=${encodeURIComponent(`/api/browser/${CARD}/layout`)}`
    const plain = await fetch(`${origin}${openPath}`, { headers: { ...relayLineHeaders(), authorization: 'Bearer tok' } })
    expect(plain.status).toBe(403)
    await plain.body?.cancel()
    const far = await farLine({ oneWayMs: 2, onStream: (stream) => serveHttpStream(stream, {
      dial: loopbackDialer(port, '127.0.0.1', sealProofHeaders()), headersFor: (headers) => ({ ...headers }), log: () => undefined
    }) })
    const link = runSeal2Link({ url: (pathname) => `https://relay.test${pathname}`, fetchFn: far.fetchFn, retryMs: 20 }, far.session)
    const stopper = new AbortController()
    const request = (path: string, signal: AbortSignal = stopper.signal, token = 'tok') => sealedFetch(link.connection, {
      method: 'GET', path, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]), headers: { authorization: `Bearer ${token}` }
    })
    const drop = async (controller: AbortController): Promise<void> => {
      const before = bridgeDetaches
      controller.abort()
      await until(() => bridgeDetaches > before, 'sealed GET detached at the Mac', 5000)
    }
    const firstController = new AbortController()
    const secondController = new AbortController()
    // Freeze only the ROI scheduling clock, not transport timers: periodic keys cannot satisfy the resume assertion.
    const originalNow = Date.now
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() =>
      new Error().stack?.includes('LayoutRoi.') ? 1_000_000 : originalNow()
    )
    const keySpy = vi.spyOn(LayoutRoi.prototype, 'key')
    try {
      let id = ''
      let after = 0
      let gen = 0
      let videoId = 0
      let videoSeq = 0
      const first = await request(openPath, firstController.signal)
      expect(first.status).toBe(200)
      for await (const event of events(first)) {
        if (event.type === 'id') id = (event.data as { id: string }).id
        if (event.type === 'c') {
          const [n, text] = event.data as [number, string]
          expect(n).toBe(after + 1)
          after = n
          const msg = readLayoutDown(JSON.parse(text))
          if (msg?.t === 'lupd' && msg.kind === 'list' && msg.part === msg.parts - 1) gen = msg.gen
        }
        if (event.type === 'v') {
          const video = readLayoutDown(JSON.parse(event.data as string))
          if (video?.t === 'rvideo' && gen === video.gen && video.key) {
            videoId = video.id
            videoSeq = video.seq
            // Drop before the iterator's cancel so we can assert the server observed the disconnect.
            await drop(firstController)
            break
          }
        }
      }
      expect(id).not.toBe('')
      expect(videoSeq).toBeGreaterThan(0)
      const prior = { ...bridgeTraffic }
      await instance.evaluate(`document.querySelector('h1').textContent = 'replayed title';
        const ctx = document.querySelector('canvas').getContext('2d'); ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 200, 100);`)
      await until(() => bridgeTraffic.layoutChars > prior.layoutChars && bridgeTraffic.video > prior.video, 'layout and video changed while detached')
      expect(keySpy).not.toHaveBeenCalled()
      const resumePath = `${endpoint}?resume=${id}&after=${after}`
      const wrongToken = await request(resumePath, stopper.signal, 'other')
      expect(wrongToken.status).toBeGreaterThanOrEqual(400)
      await wrongToken.body.cancel()
      const clearResume = await fetch(`${origin}${resumePath}`, { headers: { ...relayLineHeaders(), authorization: 'Bearer tok' } })
      expect(clearResume.status).toBe(404)
      await clearResume.body?.cancel()
      const resumed = await request(resumePath, secondController.signal)
      expect(resumed.status).toBe(200)
      let replayedTitle = false
      let freshKey = false
      for await (const event of events(resumed)) {
        if (event.type === 'id') expect(event.data).toMatchObject({ id })
        if (event.type === 'c') {
          const [n, text] = event.data as [number, string]
          expect(n).toBe(after + 1)
          after = n
          replayedTitle ||= text.includes('replayed title')
        }
        if (event.type === 'v') {
          const video = readLayoutDown(JSON.parse(event.data as string))
          freshKey ||= video?.t === 'rvideo' && video.gen === gen && video.id === videoId && video.key && video.seq > videoSeq
        }
        if (replayedTitle && freshKey) {
          await drop(secondController)
          break
        }
      }
      expect(replayedTitle).toBe(true)
      expect(freshKey).toBe(true)
      expect(keySpy).toHaveBeenCalledWith(videoId)
      const beforeOverflow = bridgeTraffic.layoutChars
      await instance.evaluate(`document.body.insertAdjacentHTML('beforeend', Array.from({ length: 3400 }, (_, i) =>
        '<div style="height:18px">overflow fixture row ' + i + '</div>').join(''))`)
      await until(() => bridgeTraffic.layoutChars - beforeOverflow > 256 * 1024, 'real layout deltas exceeded the replay budget')
      const evicted = await request(`${endpoint}?resume=${id}&after=${after}`)
      expect(evicted.status).toBe(404)
      await evicted.body.cancel()
      const fresh = await request(openPath)
      expect(fresh.status).toBe(200)
      const parts: LayoutUpdate[] = []
      for await (const event of events(fresh)) {
        if (event.type === 'id') expect(event.data).not.toMatchObject({ id })
        if (event.type !== 'c') continue
        const [, text] = event.data as [number, string]
        const update = readLayoutDown(JSON.parse(text))
        if (update?.t !== 'lupd' || update.kind !== 'list') continue
        expect(update.part).toBe(parts.length)
        parts.push(update)
        if (parts.length === update.parts) break
      }
      expect(parts.length).toBeGreaterThan(1)
      expect(new Set(parts.map((part) => `${part.gen}:${part.seq}`)).size).toBe(1)
      const list = readLayoutList(JSON.parse(parts.map((part) => part.data).join('')))
      expect(list).not.toBeNull()
      const texts = list?.e.flatMap((entry) => entry.o.filter((op) => op[0] === 6).map((op) => op[5]))
      expect(texts).toContain('overflow fixture row 3399')
      expect(texts).toContain('replayed title')
      expect(texts).not.toContain('ROI')
      await phone.evaluate(`layout.start('fixture', '', true); layout.inject(${JSON.stringify(hello)})`)
      for (const part of parts.slice(0, -1)) await phone.evaluate(`layout.inject(${JSON.stringify(part)})`)
      expect(await phone.evaluate('layout.phase().kind')).toBe('loading')
      await phone.evaluate(`layout.inject(${JSON.stringify(parts.at(-1))})`)
      await phone.until(`layout.phase().kind === 'native' && layout.texts().includes('replayed title') && !layout.texts().includes('ROI')`, 'fresh list mounts without stale content')
      report.sealed = { resumed: true, freshKey, overflow: evicted.status, freshListParts: parts.length }
    } finally {
      firstController.abort()
      secondController.abort()
      stopper.abort()
      link.close()
      far.close()
      nowSpy.mockRestore()
      keySpy.mockRestore()
    }
  }, 60_000)

  it('the actual bridge socket resumes an encrypted HTTP stream with ordered layout updates', async () => {
    await phone.goto(`${origin}/phone`)
    await instance.navigate(`${origin}/roi`)
    const endpoint = '/api/socket-bridge'
    const target = `/api/browser/${CARD}/layout`
    const far = await farLine({ oneWayMs: 2, onStream: (stream) => serveHttpStream(stream, {
      dial: loopbackDialer(port, '127.0.0.1', sealProofHeaders()), headersFor: (headers) => ({ ...headers }), log: () => undefined
    }) })
    const link = runSeal2Link({ url: (pathname) => `https://relay.test${pathname}`, fetchFn: far.fetchFn, retryMs: 20 }, far.session)
    const stop = new AbortController()
    const ask = (path: string, signal?: AbortSignal) => sealedFetch(link.connection, {
      method: 'GET', path, signal: AbortSignal.any([stop.signal, ...(signal ? [signal] : [])]), headers: { authorization: 'Bearer tok' }
    })
    const streams: { stream: BridgeStream; abort: () => void }[] = []
    const socket = new BridgeWebSocket({
      stream: (resume) => {
        const controller = new AbortController()
        const path = resume
          ? `${endpoint}?resume=${resume.id}&after=${resume.after}`
          : `${endpoint}?v=2&path=${encodeURIComponent(target)}`
        const stream = sealedEvents((signal) => ask(path, AbortSignal.any([controller.signal, signal])))
        streams.push({ stream, abort: () => controller.abort() })
        return stream
      },
      post: async (id, body, signal) => {
        const response = await sealedFetch(link.connection, {
          method: 'POST', path: `${endpoint}/${id}`, signal: AbortSignal.any([stop.signal, ...(signal ? [signal] : [])]),
          headers: { authorization: 'Bearer tok', 'content-type': 'application/json' }, body: JSON.stringify(body)
        })
        await response.body.cancel()
        return response.status === 204 ? 'ok' : response.status >= 500 ? 'retry' : 'gone'
      }
    })
    const phases: boolean[] = []
    const received: string[] = []
    socket.onresuming = (on) => { phases.push(on) }
    socket.onmessage = (event) => { received.push(String(event.data)) }
    try {
      await until(() => socket.readyState === 1 && received.some((text) => text.includes('"kind":"list"')), 'bridge mounted list')
      const previous = received.length
      const detached = bridgeDetaches
      streams[0].abort()
      await until(() => bridgeDetaches > detached && phases.includes(true), 'bridge saw network loss')
      await instance.evaluate(`document.querySelector('h1').textContent = 'bridge resumed title'`)
      await until(() => phases.includes(false) && received.slice(previous).some((text) => text.includes('bridge resumed title')), 'bridge resumed and delivered the update')
      expect(phases).toEqual([true, false])
      expect(socket.readyState).toBe(1)
      expect(streams.length).toBe(2)
    } finally {
      socket.close()
      stop.abort()
      link.close()
      far.close()
    }
  }, 40_000)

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
