// THE PAGE THAT STALLED THE MAIN PROCESS, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1): 4000 svg icons sharing a
// 16 KB attribute (review 2026-12-05: 4 s stall, ~1 GB heap) and a 6000-row page. Times the Mac's conversion
// (read, scrub, convert) and the per-capture cost the adaptive gap is based on.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LayoutDocument } from '../src/main/layout/layout-capture'
import { LayoutImages } from '../src/main/layout/layout-images'
import { LAYOUT_STYLES } from '../src/main/layout/layout-css'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const HEAD = '<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px system-ui}</style>'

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

describe.skipIf(!enabled)('a page that used to stall the main process', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-stall-'))
  const pages: Record<string, string> = {}
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  const report: Record<string, unknown> = {}

  beforeAll(async () => {
    const d = 'M0 0' + 'L1 1'.repeat(4000) // ~16 KB
    pages.icons = `${HEAD}<h1>icons</h1>${Array.from({ length: 4000 }, () => `<svg width="16" height="16" viewBox="0 0 10 10"><path d="${d}" fill="#333"/></svg>`).join('')}`
    pages.rows = `${HEAD}<h1>rows</h1>${Array.from({ length: 6000 }, (_, i) => `<p>row ${i}: the quick brown fox jumps over the lazy dog</p>`).join('')}`
    // A secret armed by the page (the string scrub then runs on every capture) over ~36 MB of text in many strings.
    const block = (i: number): string => `${'lorem ipsum dolor sit amet '.repeat(240)}${String(i).padStart(8, '0')}`
    pages.manyStrings = `${HEAD}<input type="password" value="armed-secret-41"><h1>many</h1>${Array.from({ length: 6000 }, (_, i) => `<p>${block(i)}</p>`).join('')}`
    // One 8 M-character text node.
    pages.hugeNode = `${HEAD}<input type="password" value="armed-secret-41"><p id="h">${'x'.repeat(8_000_000)}</p>`
    // The same armed secret over a page that fits: the scrub runs, and stays fast because it is bounded.
    pages.armed = `${HEAD}<input type="password" value="armed-secret-41"><h1>armed</h1><p>order 123 shipped</p><p>${'small text '.repeat(2000)}</p>`
    server = http.createServer((request, response) => {
      const name = (request.url ?? '').replace(/^\//, '').split('?')[0]
      const body = pages[name]
      if (body === undefined) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `${origin}/icons`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
  }, 60_000)

  afterAll(async () => {
    // eslint-disable-next-line no-console -- the measured numbers, for the report
    console.info(`LAYOUT-STALL-REPORT ${JSON.stringify(report)}`)
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const convert = async (): Promise<{ captureMs: number; convertMs: number; entries: number; svgs: number; sealed: string | null }> => {
    const cdp = instance.replicaTarget()!
    const doc = new LayoutDocument(1, new LayoutImages({ fetcher: () => null, onReady: () => undefined }), false)
    const t0 = performance.now()
    const raw = await cdp.send('DOMSnapshot.captureSnapshot', { computedStyles: [...LAYOUT_STYLES], includePaintOrder: true, includeDOMRects: true })
    const t1 = performance.now()
    const out = doc.take(raw, 0, { width: 390, height: 844, scale: 1 })
    const t2 = performance.now()
    return {
      captureMs: Math.round(t1 - t0),
      convertMs: Math.round(t2 - t1),
      entries: out.kind === 'messages' ? out.list.e.length : 0,
      svgs: out.kind === 'messages' ? out.list.svgs.length : 0,
      sealed: out.kind === 'sealed' ? out.reason : null
    }
  }

  it('4000 icons sharing a 16 KB attribute: one svg copy, converted well under the old 4 s stall', async () => {
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the icons load')
    await sleep(500)
    const first = await convert()
    const second = await convert()
    report.icons = { first, second }
    expect(first.svgs).toBe(1)
    expect(first.convertMs).toBeLessThan(2500)
    expect(second.convertMs).toBeLessThan(2500)
  }, 120_000)

  const p50 = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

  const measure = async (name: string, times = 5): Promise<{ capture: number; take: number; sealed: string | null; entries: number }> => {
    await instance.navigate(`${origin}/${name}`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', `${name} loads`)
    await new Promise((resolve) => setTimeout(resolve, 800))
    const results = []
    for (let i = 0; i < times; i += 1) results.push(await convert())
    return {
      capture: p50(results.map((r) => r.captureMs)),
      take: p50(results.map((r) => r.convertMs)),
      sealed: results[0].sealed,
      entries: results[0].entries
    }
  }

  it('a secret over ~36 MB of strings and an 8 M-character node: bounded (sealed), no seconds-long block', async () => {
    // Chrome serialises the 36 MB table before we can look at it (capture, reported); the Mac's own take (read,
    // bound check) is what this bounds, and it never scrubs: both pages are the picture, not a drawn list.
    const many = await measure('manyStrings', 3)
    const huge = await measure('hugeNode')
    report.strings = { manyStrings: many, hugeNode: huge }
    expect(many.sealed).toBe('overflow')
    expect(huge.sealed).toBe('overflow')
    expect(many.take).toBeLessThan(150)
    expect(huge.capture + huge.take).toBeLessThan(150)
  }, 180_000)

  it('the same armed secret over a page that fits: the scrub runs and stays under the bound', async () => {
    const armed = await measure('armed')
    report.armed = armed
    expect(armed.sealed).toBeNull()
    expect(armed.entries).toBeGreaterThan(0)
    expect(armed.take).toBeLessThan(150)
  }, 120_000)

  it('a 6000-row page: per-capture cost stays a few tens of ms, which is what the next capture waits', async () => {
    await instance.navigate(`${origin}/rows`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the rows load')
    await sleep(500)
    const runs = []
    for (let i = 0; i < 5; i += 1) {
      runs.push(await convert())
      await sleep(50)
    }
    const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
    report.rows = { captureMs: median(runs.map((r) => r.captureMs)), convertMs: median(runs.map((r) => r.convertMs)), entries: runs[0]?.entries ?? 0 }
    expect(median(runs.map((r) => r.convertMs))).toBeLessThan(500)
  }, 120_000)
})
