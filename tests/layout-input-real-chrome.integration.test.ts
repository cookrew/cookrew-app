// THE FINGER ON THE LAYOUT STREAM, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1), on the Mac's clock.
//
// A bench page (a counter button, a text field, a slider driven by pointer events) in a real card Chrome; a plain
// watcher on the real route sends what a phone sends. Measured: tap → the list that shows it, a typed character →
// the list that shows it, and a drag replayed as TRUSTED touch whose spacing on the page matches the phone's.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { LayoutWatcher } from './support/layout-watcher'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-bench'

export const BENCH_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font:16px sans-serif} button{display:block;margin:20px;width:200px;height:60px;font-size:20px}
#track{position:relative;margin:20px;width:300px;height:40px;background:#ddd;border-radius:20px;touch-action:none}
#handle{position:absolute;left:0;top:0;width:40px;height:40px;border-radius:20px;background:#36c;cursor:grab}
input{margin:20px;width:300px;height:36px;font-size:18px}</style>
<button id="b">count 0</button>
<input id="t" placeholder="type here">
<div id="track"><div id="handle"></div></div>
<p id="pos">pos 0</p>
<script>
  let n = 0; window.events = [];
  document.getElementById('b').addEventListener('click', (e) => { n++; e.target.textContent = 'count ' + n; });
  const h = document.getElementById('handle'), track = document.getElementById('track');
  let down = null;
  track.addEventListener('pointerdown', (e) => { down = e.clientX - h.offsetLeft; track.setPointerCapture(e.pointerId); events.push({ type: e.type, t: performance.now(), trusted: e.isTrusted, kind: e.pointerType }); });
  track.addEventListener('pointermove', (e) => { if (down === null) return; events.push({ type: e.type, t: performance.now(), trusted: e.isTrusted, kind: e.pointerType });
    const x = Math.max(0, Math.min(260, e.clientX - down)); h.style.left = x + 'px'; document.getElementById('pos').textContent = 'pos ' + Math.round(x); });
  track.addEventListener('pointerup', (e) => { down = null; events.push({ type: e.type, t: performance.now(), trusted: e.isTrusted, kind: e.pointerType }); });
</script>`

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(2)
  }
}
const quantile = (list: number[], q: number): number => {
  const sorted = [...list].sort((a, b) => a - b)
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] * 10) / 10
}

describe.skipIf(!enabled)('trusted input on the layout stream, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-input-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let route: ReplicaRoute

  beforeAll(async () => {
    route = createReplicaRoute({ getInstance: async () => instance, enabled: () => true, paired: (token) => token === 'tok', replicaOn: () => true })
    server = http.createServer((_request, response) => void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(BENCH_PAGE))
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `${origin}/bench`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('tap → drawn, typing → drawn, and a drag replayed trusted at the phone spacing', async () => {
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the bench loads')
    const w = new LayoutWatcher(origin, CARD)
    await until(() => w.texts().includes('count 0'), 'the first list')
    // The Mac's viewport follows the phone's (spike: a 35–44 px mismatch put taps off).
    w.send({ t: 'lhi', vw: 390, vh: 761, dpr: 3 })
    await until(() => w.list?.vh === 761, 'the Mac viewport takes the phone height')
    let seq = 0
    const boxOf = (text: string): number[] => {
      const op = w.list!.e.flatMap((e) => e.o).find((o) => o[0] === 6 && o[5] === text)!
      return [(op[1] as number) + 10, (op[2] as number) + 10]
    }
    const tapMs: number[] = []
    for (let i = 1; i <= 10; i += 1) {
      const [x, y] = boxOf(`count ${i - 1}`)
      const at = performance.now()
      w.send({ t: 'ldown', seq: ++seq, kind: 'touch', x, y, sy: 0 })
      w.send({ t: 'lup', seq: ++seq, t0: 40, x, y })
      await until(() => w.texts().includes(`count ${i}`), `tap ${i} is drawn`)
      tapMs.push(performance.now() - at - 40)
      await sleep(80)
    }
    // Typing: focus the field by a tap, then one character at a time.
    const field = w.list!.e.find((e) => e.h === 't')!
    const [fx, fy] = [(field.o[0][1] as number) + 20, (field.o[0][2] as number) + 10]
    w.send({ t: 'ldown', seq: ++seq, kind: 'touch', x: fx, y: fy, sy: 0 })
    w.send({ t: 'lup', seq: ++seq, t0: 40, x: fx, y: fy })
    await until(() => w.said.some((m) => m.t === 'lfocus' && m.editable), 'the field has the focus')
    const typeMs: number[] = []
    let typed = ''
    for (const ch of 'layout ok') {
      typed += ch
      const at = performance.now()
      w.send({ t: 'ltext', seq: ++seq, text: ch })
      await until(() => w.texts().includes(typed), `"${typed}" is drawn`)
      typeMs.push(performance.now() - at)
    }
    // A drag: 40 points 16 ms apart, sent in batches of 4 as a phone's frames would carry them.
    await instance.evaluate('events.length = 0')
    const handle = w.list!.e.find((e) => e.h === 'd')
    expect(handle).toBeDefined()
    const hb = handle!.o[0]
    const sx = (hb[1] as number) + 20
    const sy = (hb[2] as number) + 20
    w.send({ t: 'ldown', seq: ++seq, kind: 'touch', x: sx, y: sy, sy: 0 })
    const points = Array.from({ length: 40 }, (_, i) => ({ t: 16 * (i + 1), x: sx + 6 * (i + 1), y: sy, seq: ++seq }))
    for (let i = 0; i < points.length; i += 4) {
      w.send({ t: 'lmove', pts: points.slice(i, i + 4) })
      await sleep(64)
    }
    w.send({ t: 'lup', seq: ++seq, t0: 16 * 41, x: sx + 240, y: sy })
    await until(() => w.texts().some((t) => t === 'pos 240' || t === 'pos 260'), 'the slider moved on the page')
    const events = (await instance.evaluate('events')) as { type: string; t: number; trusted: boolean; kind: string }[]
    const moves = events.filter((e) => e.type === 'pointermove')
    const gaps = moves.slice(1).map((e, i) => e.t - moves[i].t)
    const lastDelta = w.said.filter((m) => m.t === 'lupd').length
    // eslint-disable-next-line no-console -- the measured numbers, for the report
    console.info(JSON.stringify({
      tapToListMs: { p50: quantile(tapMs, 0.5), p95: quantile(tapMs, 0.95) },
      typeToListMs: { p50: quantile(typeMs, 0.5), p95: quantile(typeMs, 0.95) },
      drag: { delivered: moves.length, sent: 40, gapP50: quantile(gaps, 0.5), gapP95: quantile(gaps, 0.95), trusted: events.every((e) => e.trusted), kinds: [...new Set(events.map((e) => e.kind))] },
      updates: lastDelta
    }))
    expect(events.every((e) => e.trusted)).toBe(true)
    expect(new Set(events.map((e) => e.kind))).toEqual(new Set(['touch']))
    expect(moves.length).toBeGreaterThanOrEqual(30)
    expect(quantile(gaps, 0.5)).toBeGreaterThan(10)
    expect(quantile(gaps, 0.5)).toBeLessThan(24)
    w.close()
  }, 90_000)
})
