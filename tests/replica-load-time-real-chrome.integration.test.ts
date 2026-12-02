// THE FIRST CARD OPEN, TIMED IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1; QA 2026-12-01, load time).
//
// The card is a HeadlessInstance showing a long page; the phone runs the real
// replica run (replica-run.ts) over the Mac's real /replica socket, with rrweb
// a chunk of its own as in the console's build. Every fetch of that chunk is
// HELD for HOLD_MS and served no-store, so each card open is a cold chunk on a
// slow phone. The socket's upgrade can be held LINE_MS too: the relay's dial.
//
// Proven (the order of things), and printed (card open → native, ms, which also
// depends on how fast the Mac records its snapshot, so it is not asserted):
//   - the line is dialled at once and is open while the chunk is still held: its
//     wait is spent while the code loads, not after it;
//   - with the console's idle warm-up (console/replica-warm.ts) done first, the
//     card open does not ask for the chunk at all and has the code at once.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { launchBrowser, type Browser } from './support/chrome-driver'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const PHONE = { width: 390, height: 844, mobile: true }
const CARD = 'card-1'
/** How long every fetch of rrweb's chunk is held: a cold chunk on a slow phone. */
const HOLD_MS = 1000
/** How long the replica socket's upgrade is held in the slow-line runs: the relay's dial. */
const LINE_MS = 600
const RUNS = 3

const ROWS = Array.from({ length: 1500 }, (_, n) => `<li class="row"><b>Row ${n}</b> <span>${'lorem ipsum '.repeat(4)}</span></li>`).join('')
const SITE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Long</title><ul>${ROWS}</ul>`

type Marks = Partial<Record<'start' | 'dial' | 'open' | 'message' | 'code' | 'native', number>>
interface Timed {
  readonly marks: Marks
  /** Fetches of the chunk this card open made (0: it was in hand). */
  readonly chunkAsks: number
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const since = (marks: Marks, name: keyof Marks): number => Math.round((marks[name] ?? Number.NaN) - (marks.start ?? Number.NaN))

describe.skipIf(!enabled)('the first card open, timed in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-load-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let browser: Browser
  let route: ReplicaRoute
  let lineMs = 0
  const chunkAsks: { at: number; answered: number }[] = []
  const files = new Map<string, Uint8Array>()

  beforeAll(async () => {
    const out = await build({
      entryPoints: ['tests/support/replica-timing-fixture.ts'],
      bundle: true,
      splitting: true,
      format: 'esm',
      outdir: path.join(root, 'out'),
      write: false,
      platform: 'browser',
      loader: { '.css': 'empty' }
    })
    for (const file of out.outputFiles) files.set(`/${path.basename(file.path)}`, file.contents)
    if (![...files.keys()].some((name) => name.includes('rrweb.vendor'))) throw new Error(`rrweb is not a chunk of its own: ${[...files.keys()].join(', ')}`)
    route = createReplicaRoute({ getInstance: async () => instance, enabled: () => true, paired: (token) => token === 'tok', replicaOn: () => true, hub: { lingerMs: 0 } })
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://x')
      const script = files.get(url.pathname)
      if (script) {
        const send = (): void => void response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(script)
        if (!url.pathname.includes('rrweb.vendor')) return send()
        const ask = { at: Date.now(), answered: 0 }
        chunkAsks.push(ask)
        return void setTimeout(() => {
          ask.answered = Date.now()
          send()
        }, HOLD_MS)
      }
      void route.serveResource(request, response).then((handled) => {
        if (handled) return
        if (url.pathname === '/site/page') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SITE)
        if (url.pathname === '/phone') {
          return void response
            .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
            .end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}#stage{width:390px;height:844px}</style><div id="stage"></div><script type="module" src="/replica-timing-fixture.js"></script>')
        }
        response.writeHead(404).end()
      })
    })
    const upgrade = dispatchUpgrade(route, (_request, socket) => socket.destroy())
    server.on('upgrade', (request: http.IncomingMessage, socket: Duplex) => void setTimeout(() => upgrade(request, socket), lineMs))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: PHONE.width,
      height: PHONE.height,
      tabs: [{ id: 'tab-a', url: `${origin}/site/page`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    browser = await launchBrowser()
    const deadline = Date.now() + 20_000
    while ((await instance.evaluate('document.readyState')) !== 'complete' && Date.now() < deadline) await sleep(50)
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await browser?.close()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  /** One card open on a fresh phone page: cold chunk, or warmed by the console's idle fetch first. */
  async function open(options: { line: number; warm: boolean }): Promise<Timed> {
    lineMs = options.line
    const phone = await browser.open(PHONE)
    try {
      await phone.goto(`${origin}/phone`)
      await phone.until('window.timing ? true : null', 'the phone page is up')
      if (options.warm) {
        const asked = chunkAsks.length
        await phone.evaluate('timing.warm()')
        const deadline = Date.now() + 15_000
        while (!(chunkAsks.length > asked && (chunkAsks.at(-1)?.answered ?? 0) > 0) && Date.now() < deadline) await sleep(20)
        if (chunkAsks.length === asked) throw new Error('the idle warm-up never asked for the chunk')
        // The answered chunk is parsed and run before the card opens.
        await sleep(300)
      }
      const before = chunkAsks.length
      await phone.evaluate(`timing.start(${JSON.stringify(CARD)}, 'tok')`)
      await phone.until('timing.phase().kind === "native" ? true : null', 'the copy is native', 20_000)
      return { marks: await phone.evaluate<Marks>('timing.marks()'), chunkAsks: chunkAsks.length - before }
    } finally {
      await phone.close()
      const deadline = Date.now() + 10_000
      while (route.activeCount() > 0 && Date.now() < deadline) await sleep(20)
    }
  }

  async function series(label: string, options: { line: number; warm: boolean }): Promise<Timed[]> {
    const runs: Timed[] = []
    for (let n = 0; n < RUNS; n += 1) runs.push(await open(options))
    const col = (name: keyof Marks): string => runs.map((run) => since(run.marks, name)).join('/')
    process.stdout.write(
      `replica load time [${label}]: native ${median(runs.map((run) => since(run.marks, 'native')))} ms median ` +
        `(native ${col('native')}; line open ${col('open')}; first message ${col('message')}; code ${col('code')}; chunk asks ${runs.map((run) => run.chunkAsks).join('/')})\n`
    )
    return runs
  }

  it('a cold chunk, a fast line: the line is open before the code is in, and the copy is drawn when the code is', async () => {
    const runs = await series(`cold chunk held ${HOLD_MS} ms, line 0 ms`, { line: 0, warm: false })
    // Only the order is asserted; how long the Mac takes to record its snapshot is printed, not held to.
    for (const { marks, chunkAsks: asks } of runs) {
      expect(asks).toBe(1)
      expect(since(marks, 'code')).toBeGreaterThanOrEqual(HOLD_MS - 50)
      // Dialled while the chunk was still held (the old run dialled only after it), and open before it came.
      expect(since(marks, 'dial')).toBeLessThan(since(marks, 'code') - HOLD_MS / 2)
      expect(since(marks, 'open')).toBeLessThan(since(marks, 'code'))
    }
  }, 120_000)

  it(`a cold chunk, a slow line (${LINE_MS} ms dial): the two waits overlap, not add up`, async () => {
    const runs = await series(`cold chunk held ${HOLD_MS} ms, line ${LINE_MS} ms`, { line: LINE_MS, warm: false })
    for (const { marks } of runs) {
      // The line was dialled while the chunk was still held, and its dial was spent while the code loaded.
      // (How long the Mac then takes to record its snapshot is the Mac's, and varies with its load.)
      expect(since(marks, 'dial')).toBeLessThan(since(marks, 'code') - HOLD_MS / 2)
      expect(since(marks, 'open')).toBeLessThan(since(marks, 'code'))
    }
  }, 120_000)

  it('warmed at idle by the console: the card open asks for no chunk, so it never waits on the hold', async () => {
    const runs = await series('warmed at idle, line 0 ms', { line: 0, warm: true })
    for (const { chunkAsks: asks } of runs) expect(asks).toBe(0)
  }, 120_000)
})
