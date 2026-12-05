// IMAGES A PAGE LOADED BEFORE ANY PHONE CAME, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// A card page loads a gallery while nobody watches; only then does a phone open its layout stream. The site logs
// every request it gets. With the card keeping its page bodies (headless-chrome.ts · keepPageBodies, the switch on):
// the gallery's images are drawn from Chrome's buffer and the site sees NO new request. An image over the per-body
// bound (Chrome does not keep it) is an 'img' ROI, drawn from the card's own screen as H.264. Without kept bodies,
// every image is that ROI or a neutral placeholder, and still no request. The memory each costs is measured.
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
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
const CARD = 'card-images'
const PHOTOS = 12

/** An uncompressed (stored) PNG of noise: its size is its pixels, as a photo's would be. */
function noisePng(w: number, h: number, seed: number): Buffer {
  const rows = Buffer.alloc((w * 3 + 1) * h)
  for (let i = 0; i < rows.length; i += 1) rows[i] = ((i + seed * 7919) * 2654435761) >>> 24
  for (let y = 0; y < h; y += 1) rows[y * (w * 3 + 1)] = 0
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body) >>> 0)
    return Buffer.concat([length, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))])
}

/** Resident memory (KB) of a Chrome and every process it started. */
function treeRssKb(pid: number): number {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const inTree = new Set([pid])
  for (let grew = true; grew; ) {
    grew = false
    for (const [p, pp] of rows) if (inTree.has(pp) && !inTree.has(p)) (inTree.add(p), (grew = true))
  }
  return rows.filter(([p]) => inTree.has(p)).reduce((sum, [, , rss]) => sum + rss, 0)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(40)
  }
}

describe.skipIf(!enabled)('images loaded before the phone came, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-images-'))
  const photos = Array.from({ length: PHOTOS }, (_, i) => noisePng(240, 160, i))
  // Over the per-body bound (4 MB): Chrome's buffer does not keep it, so the phone draws it from the screen.
  const big = noisePng(1300, 1100, 99)
  // ~29 MB of photos (under the 64 MB buffer): what keeping bodies costs, as the RSS a load of it adds.
  const heavy = Array.from({ length: 24 }, (_, i) => noisePng(640, 640, 200 + i))
  const log: string[] = []
  const pages: Record<string, string> = {}
  let server: http.Server
  let origin = ''
  let route: ReplicaRoute
  let instance: HeadlessInstance
  let encoder: Awaited<ReturnType<typeof encoderChrome>>
  const report: Record<string, unknown> = {}

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const url = request.url ?? ''
      log.push(url)
      const photo = /^\/photo(\d+)\.png/.exec(url)
      if (photo) return void response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(photos[Number(photo[1])])
      const heavyOne = /^\/heavy(\d+)\.png/.exec(url)
      if (heavyOne) return void response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(heavy[Number(heavyOne[1])])
      if (url.startsWith('/big.png')) return void response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(big)
      const body = pages[url.replace(/^\//, '')]
      if (body === undefined) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body)
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    pages.encoder = '<!doctype html><title>encoder</title>'
    pages.blank = '<!doctype html><title>blank</title>'
    pages.gallery = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}img{display:block;width:120px;height:80px;margin:4px}</style>
      <img src="/big.png" style="width:200px;height:170px">${photos.map((_, i) => `<img src="/photo${i}.png">`).join('')}`
    pages.heavy = `<!doctype html><style>img{width:40px;height:40px}</style>${heavy.map((_, i) => `<img src="/heavy${i}.png">`).join('')}`
    encoder = await encoderChrome(chrome as string, `${origin}/encoder`)
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      layout: { encoder: createCastEncoder(async () => encoder.page) }
    })
  }, 60_000)

  afterAll(async () => {
    // eslint-disable-next-line no-console -- the measured numbers, for the report
    console.info(`LAYOUT-IMAGES-REPORT ${JSON.stringify(report)}`)
    route?.shutdown()
    encoder?.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const run = async (keep: boolean): Promise<Record<string, unknown>> => {
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, keep ? 'keep' : 'plain'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `${origin}/blank`, title: '' }],
      activeTabId: 'tab-a',
      keepPageBodies: () => keep,
      // A card nobody watched before: keeping starts when a viewer attaches (or never).
      watchBodiesFromAttach: () => false
    })
    await instance.start()
    try {
      // The phone's attach (or its absence), then the page loads: only then are bodies kept.
      if (keep) await instance.markWatched()
      await instance.navigate(`${origin}/gallery`)
      await until(async () => (await instance.evaluate(`[...document.images].every((i) => i.complete && i.naturalWidth > 0)`)) === true, 'the gallery loads')
      await sleep(1500)
      const pid = instance.processId as number
      const rssKb = treeRssKb(pid)
      const loaded = log.length
      // Only now does a phone come.
      const w = new LayoutWatcher(origin, CARD)
      await until(() => w.list !== null, 'the first list')
      const ops = (): unknown[][] => (w.list?.e ?? []).flatMap((e) => e.o as unknown[][])
      if (keep) await until(() => ops().filter((o) => o[0] === 5).length === PHOTOS, 'every photo drawn from the kept bodies')
      await until(() => ops().some((o) => o[0] === 9 && o[5] === 'img'), 'the big picture as an img ROI')
      const bigNode = (w.list?.e ?? []).find((e) => e.o.some((o) => o[0] === 9 && o[5] === 'img'))!.n
      await until(() => w.said.some((m) => m.t === 'rvideo' && (m as LayoutVideo).id === bigNode), 'the big picture comes as H.264', 30_000)
      await sleep(1000)
      const result = {
        rssMb: Math.round(rssKb / 102.4) / 10,
        photosDrawn: ops().filter((o) => o[0] === 5).length,
        imgRois: ops().filter((o) => o[0] === 9 && o[5] === 'img').length,
        placeholders: ops().filter((o) => o[0] === 9 && o[5] === 'imgwait').length,
        imageBytesSent: w.said.filter((m) => m.t === 'limg').reduce((s, m) => s + (m.t === 'limg' ? m.data.length * 0.75 : 0), 0),
        requestsAfterThePhoneCame: log.slice(loaded)
      }
      w.close()
      // The memory a ~29 MB image page adds to this card's Chrome, settled.
      await sleep(1500)
      const before = treeRssKb(pid)
      await instance.navigate(`${origin}/heavy`)
      await until(async () => (await instance.evaluate(`[...document.images].every((i) => i.complete && i.naturalWidth > 0)`)) === true, 'the heavy page loads')
      await sleep(3000)
      return { ...result, heavyPageAddsMb: Math.round((treeRssKb(pid) - before) / 102.4) / 10 }
    } finally {
      await instance.stop()
    }
  }

  it('with kept bodies every photo is drawn and the site sees no new request; without, they are ROIs and still none', async () => {
    const kept = await run(true)
    const plain = await run(false)
    report.kept = kept
    report.plain = plain
    report.photoBytes = photos.reduce((s, p) => s + p.length, 0)
    report.bigBytes = big.length
    report.heavyBytes = heavy.reduce((s, p) => s + p.length, 0)
    expect(kept.requestsAfterThePhoneCame).toEqual([])
    expect(plain.requestsAfterThePhoneCame).toEqual([])
    expect(kept.photosDrawn).toBe(PHOTOS)
    expect(plain.photosDrawn).toBe(0)
    expect((plain.imgRois as number) + (plain.placeholders as number)).toBe(PHOTOS + 1)
  }, 180_000)
})
