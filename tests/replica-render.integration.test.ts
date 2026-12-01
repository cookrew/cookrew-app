// THE PHONE'S PAGE REPLICA IN A REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// 1. Fidelity: the report page recorded by the spike (tests/fixtures/replica)
//    goes over the wire as hello + snapshot chunks + scroll batches, is drawn in
//    the sandboxed host, and its screenshot is compared with the source page's
//    own, at the same viewport, by the spike's pixel diff.
// 2. The walls: under the console's real policy, the copy fetches nothing (not
//    even from the console's own origin), runs no script and no inline handler,
//    and applies changes at once whether the Mac's clock is ahead or behind.
// 3. The card: ReplicaFrame over the untouched picture, on its own socket:
//    the badge, scroll intents and their echo, a gap, the picture fallback, and
//    nothing at all with the flag off.
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome } from '../src/main/headless-chrome'
import { snapshotChunks, type ReplicaSnapshot } from '../src/shared/replica-wire'
import { REPLICA_HOST_CSP } from '../src/renderer/src/replica/replica-host-doc'
import { launchBrowser, type Browser, type Tab, type Viewport } from './support/chrome-driver'
import { PIXEL_DIFF, type PixelDiff } from './support/pixel-diff'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore plain JS: the console host's own header writer
import { consolePolicy } from '../scripts/console-host-files.mjs'

const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && findChrome() !== null

const PHONE: Viewport = { width: 390, height: 844, mobile: true }
const fixtures = path.join(__dirname, 'fixtures', 'replica')

interface Recorded {
  readonly type: number
  readonly timestamp: number
  readonly data: { readonly width?: number; readonly height?: number; readonly source?: number; readonly y?: number }
}

const recorded = JSON.parse(gunzipSync(readFileSync(path.join(fixtures, 'report-events.json.gz'))).toString('utf8')) as Recorded[]

/** A small document of our own: ids fixed so changes can name its nodes. */
function syntheticSnapshot(probe: string | null, at: number): object[] {
  const element = (id: number, tagName: string, attributes: Record<string, string>, childNodes: object[] = []): object => ({ type: 2, id, tagName, attributes, childNodes })
  const head = probe ? [element(5, 'link', { rel: 'stylesheet', href: `${probe}/sheet.css` })] : []
  const body = [
    element(7, 'p', { id: 'line' }, [{ type: 3, id: 8, textContent: 'before' }]),
    ...(probe ? [element(9, 'img', { src: `${probe}/img.png`, width: '10', height: '10' })] : []),
    element(10, 'script', {}, [{ type: 3, id: 11, textContent: 'parent.parent.__replicaRan = "snapshot"' }]),
    element(12, 'div', { style: 'height:6000px' })
  ]
  const node = {
    type: 0,
    id: 1,
    childNodes: [
      { type: 1, id: 2, name: 'html', publicId: '', systemId: '' },
      element(3, 'html', {}, [
        element(4, 'head', {}, head),
        element(6, 'body', { style: `margin:0;${probe ? `background:url(${probe}/bg.png)` : ''}` }, body)
      ])
    ]
  }
  return [
    { type: 4, timestamp: at, data: { href: 'https://example.test/', width: 390, height: 700 } },
    { type: 2, timestamp: at, data: { node, initialOffset: { left: 0, top: 0 } } }
  ]
}

const textChange = (value: string, at: number): object => ({ type: 3, timestamp: at, data: { source: 0, texts: [{ id: 8, value }], attributes: [], removes: [], adds: [] } })
const scrollChange = (y: number, at: number): object => ({ type: 3, timestamp: at, data: { source: 3, id: 1, x: 0, y } })
const hello = (gen: number, vw: number, vh: number, extra: object = {}): object => ({ t: 'rhello', v: 1, gen, title: 'replica', vw, vh, ...extra })
const mut = (gen: number, seq: number, ops: object[]): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify(ops) })

describe.skipIf(!enabled)('the page replica in Chrome', () => {
  let server: Server
  let browser: Browser
  let origin: string
  const probeHits: string[] = []

  beforeAll(async () => {
    const bundle = async (entry: string): Promise<Uint8Array> =>
      (await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' } })).outputFiles[0].contents
    const render = await bundle('tests/support/replica-render-fixture.ts')
    const card = await bundle('tests/support/replica-frame-fixture.tsx')
    const policy = consolePolicy({ api: 'https://api.cookrew.dev' }) as string
    const page = (body: string): string => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${body}`
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://x')
      if (url.pathname.startsWith('/probe/')) {
        probeHits.push(url.pathname)
        response.writeHead(200, { 'content-type': url.pathname.endsWith('.css') ? 'text/css' : 'image/png' }).end('')
        return
      }
      if (url.pathname === '/source.html') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(path.join(fixtures, 'report.html')))
        return
      }
      const js = url.pathname === '/render.js' ? render : url.pathname === '/card.js' ? card : null
      if (js) {
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(js)
        return
      }
      const html =
        url.pathname === '/card'
          ? page('<style>html,body{margin:0}#root{width:390px;height:700px;display:flex;flex-direction:column}.browser-body{flex:1;min-height:0}.browser-frame{position:relative;overflow:hidden}</style><main id="root"></main><script src="/card.js"></script>')
          : page('<style>html,body{margin:0}#stage{position:absolute;left:0;top:0;width:390px;height:844px}</style><div id="stage"></div><script src="/render.js"></script>')
      // The console's own policy (scripts/console-host-files.mjs): what the replica really runs under.
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy }).end(html)
    })
    await once(server.listen(0, '127.0.0.1'), 'listening')
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await launchBrowser()
  }, 60_000)

  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      server?.close()
    }
  })

  const shot = async (tab: Tab): Promise<string> => (await tab.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data
  const diff = (tab: Tab, a: string, b: string): Promise<PixelDiff> => tab.evaluate<PixelDiff>(`(${PIXEL_DIFF})(${JSON.stringify(a)}, ${JSON.stringify(b)})`)
  const feed = async (tab: Tab, messages: readonly object[]): Promise<void> => {
    for (const message of messages) await tab.evaluate(`replica.take(${JSON.stringify(message)})`)
  }
  const settle = async (tab: Tab): Promise<void> => {
    await tab.evaluate('document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))')
  }

  /** What the Mac sends a phone that asked for gzip, compressed whatever its size, so Chrome's own DecompressionStream opens every one. */
  const zipped = (text: string): string => gzipSync(Buffer.from(text, 'utf8')).toString('base64')
  const encoded = (encoding: 'plain' | 'gzip') => ({
    snapshot: (events: object[]): ReplicaSnapshot[] =>
      encoding === 'gzip' ? snapshotChunks(1, zipped(JSON.stringify(events)), 'gzip') : snapshotChunks(1, JSON.stringify(events)),
    mut: (gen: number, seq: number, ops: object[]): object =>
      encoding === 'gzip' ? { t: 'rmut', gen, seq, ops: zipped(JSON.stringify(ops)), enc: 'gzip' } : mut(gen, seq, ops)
  })

  it.each(['plain', 'gzip'] as const)('draws the recorded report page as the source page looks, before and after the recorded scroll (%s)', async (encoding) => {
    const wire = encoded(encoding)
    const meta = recorded[0]
    const full = recorded[1]
    expect([meta.type, full.type]).toEqual([4, 2])
    const scrolls = recorded.slice(2, 22)
    expect(scrolls.every((event) => event.type === 3 && event.data.source === 3)).toBe(true)
    expect(scrolls.at(-1)?.data.y).toBe(6000)

    // One tab at a time: a background tab stops answering evaluate (the spike's harness trap 3).
    const source = await browser.open(PHONE)
    let sourceTop: string
    let sourceScrolled: string
    try {
      await source.goto(`${origin}/source.html`)
      await settle(source)
      sourceTop = await shot(source)
      await source.evaluate('window.scrollTo(0, 6000)')
      await settle(source)
      expect(await source.evaluate('document.scrollingElement.scrollTop')).toBe(6000)
      sourceScrolled = await shot(source)
    } finally {
      await source.close()
    }
    const phone = await browser.open(PHONE)
    try {
      await phone.goto(`${origin}/`)
      expect(await phone.evaluate('replica.start()')).toBe(true)
      const chunks = wire.snapshot([meta, full])
      if (encoding === 'plain') expect(chunks.length).toBeGreaterThan(1)
      else expect(chunks.every((chunk) => chunk.enc === 'gzip')).toBe(true)
      await feed(phone, [hello(1, meta.data.width ?? 0, meta.data.height ?? 0), ...chunks])
      await phone.until('replica.phase().kind === "native" && replica.scrollY() === 0', 'the snapshot is mounted')
      await phone.evaluate('replica.settled()')

      const first = await diff(phone, sourceTop, await shot(phone))
      expect(first.size).toEqual([780, 1688, 780, 1688])
      expect(first.whiteBPct).toBeLessThan(99)
      expect(first.realPct).toBeLessThan(1)

      // Four batches, in order, numbered from 1: the copy ends where the source page was scrolled to.
      const batches = [0, 1, 2, 3].map((n) => wire.mut(1, n + 1, scrolls.slice(n * 5, n * 5 + 5)))
      await feed(phone, batches)
      await phone.until('replica.scrollY() === 6000', 'the copy scrolled to 6000')
      await phone.evaluate('replica.settled()')
      const scrolled = await diff(phone, sourceScrolled, await shot(phone))
      expect(scrolled.realPct).toBeLessThan(1)
      expect(await phone.evaluate('replica.sent')).toEqual([])

      const problems = phone.problems.filter((problem) => problem.kind !== 'csp')
      expect(problems).toEqual([])
      const onWire = chunks.reduce((sum, chunk) => sum + chunk.data.length, 0)
      process.stdout.write(`replica ${encoding}: snapshot ${Buffer.byteLength(JSON.stringify([meta, full]))} bytes raw, ${onWire} on the wire in ${chunks.length} chunk(s)\n`)
      process.stdout.write(`replica pixel diff (${encoding}): first view real ${first.realPct.toFixed(3)}% (visible ${first.visiblePct.toFixed(3)}%), after scroll real ${scrolled.realPct.toFixed(3)}% (visible ${scrolled.visiblePct.toFixed(3)}%)\n`)
    } finally {
      await phone.close()
    }
  }, 90_000)

  it('runs nothing and fetches nothing, and applies changes at once whatever either clock says', async () => {
    const phone = await browser.open(PHONE)
    try {
      await phone.goto(`${origin}/`)
      await phone.evaluate('replica.start()')
      probeHits.length = 0
      const probe = `${origin}/probe`
      const ahead = Date.now() + 3_600_000
      await feed(phone, [hello(1, 390, 700), ...snapshotChunks(1, JSON.stringify(syntheticSnapshot(probe, ahead)))])
      await phone.until('replica.text("#line") === "before"', 'the synthetic copy is mounted')
      expect(await phone.evaluate('replica.walls()')).toEqual({
        hostSandbox: 'allow-same-origin',
        hostPolicy: REPLICA_HOST_CSP,
        hostScripts: 0,
        innerSandbox: 'allow-same-origin'
      })

      // The Mac's clock an hour ahead of the phone's, then an hour behind: both applied at once.
      await feed(phone, [mut(1, 1, [textChange('ahead', ahead)])])
      await phone.until('replica.text("#line") === "ahead"', 'a change stamped an hour ahead is applied', 2000)
      await feed(phone, [mut(1, 2, [textChange('behind', Date.now() - 3_600_000)])])
      await phone.until('replica.text("#line") === "behind"', 'a change stamped an hour behind is applied', 2000)

      await phone.evaluate(`replica.plant(${JSON.stringify(probe)})`)
      await new Promise((done) => setTimeout(done, 1000))
      expect(await phone.evaluate('window.__replicaRan ?? null')).toBeNull()
      // Not the stylesheet, the picture, the CSS background or the planted image: not even from the console's own origin.
      expect(probeHits).toEqual([])
      expect(await phone.evaluate('replica.phase().kind')).toBe('native')
    } finally {
      await phone.close()
    }
  }, 60_000)

  describe('the card face', () => {
    // ONE LINE AT A TIME: a card with the replica on dials the replica only; the
    // picture is mounted the moment the copy falls back. With the flag off the
    // picture is the only line, as before.
    const openCard = async (tab: Tab, query = ''): Promise<void> => {
      await tab.goto(`${origin}/card${query}`)
      await tab.until('card.replica() !== undefined || card.stream() !== undefined', 'a line dialed')
    }

    it('draws the copy over the picture, sends the finger\'s scroll, not the Mac\'s, resyncs a gap and falls back to the picture', async () => {
      const tab = await browser.open(PHONE)
      try {
        await openCard(tab)
        await tab.until('card.replica() !== undefined', 'the replica line dialed')
        // The picture's line is not opened at all while the copy is the face.
        expect(await tab.evaluate('card.stream() ?? null')).toBeNull()
        expect(await tab.evaluate('card.badge()')).toBe('画面 · 载入中')
        await tab.evaluate('card.replica().open()')
        const snapshot = snapshotChunks(1, JSON.stringify(syntheticSnapshot(null, Date.now())))
        for (const message of [hello(1, 390, 700), ...snapshot]) await tab.evaluate(`card.replica().receive(${JSON.stringify(message)})`)
        await tab.until('card.face() === "native" && card.stageShown()', 'the copy is drawn')
        // The badge now carries what the card has cost on the replica socket (owner 2026-12-02).
        expect(await tab.evaluate('card.badge()')).toMatch(/^原生(?: · \d+(?:\.\d)? (?:B|KB|MB))?$/)

        // The finger scrolls the copy: one intent, the document's own position, for the gen on screen.
        await tab.evaluate('card.scrollTo(1234)')
        await tab.until('card.replica().sent.some((m) => m.t === "rscroll" && m.y === 1234)', 'the scroll went to the Mac')
        expect(await tab.evaluate('card.replica().sent.filter((m) => m.t === "rscroll").at(-1)')).toEqual({ t: 'rscroll', gen: 1, id: 0, x: 0, y: 1234 })

        // The Mac scrolls the page: the copy follows, and that position is not sent back.
        await tab.evaluate(`card.replica().receive(${JSON.stringify(mut(1, 1, [scrollChange(500, Date.now())]))})`)
        await tab.until('card.scrollY() === 500', 'the copy followed the Mac')
        await new Promise((done) => setTimeout(done, 300))
        expect(await tab.evaluate('card.replica().sent.some((m) => m.t === "rscroll" && m.y === 500)')).toBe(false)

        // A gap asks for the gen again.
        await tab.evaluate(`card.replica().receive(${JSON.stringify(mut(1, 3, [scrollChange(900, Date.now())]))})`)
        await tab.until('card.replica().sent.some((m) => m.t === "rresync")', 'a resync was asked')
        expect(await tab.evaluate('card.replica().sent.find((m) => m.t === "rresync")')).toEqual({ t: 'rresync', gen: 1, have: 1 })
        expect(await tab.evaluate('card.scrollY()')).toBe(500)

        // The next document cannot be copied: the picture, said in the badge; the replica line closes, the picture's does not.
        await tab.evaluate(`card.replica().receive(${JSON.stringify(hello(2, 390, 700, { picture: true }))})`)
        await tab.until('card.face() === "picture"', 'back to the picture')
        expect(await tab.evaluate('card.badge()')).toMatch(/^画面 · 此页不支持原生(?: · \d+(?:\.\d)? (?:B|KB|MB))?$/)
        expect(await tab.evaluate('card.stageShown()')).toBe(false)
        expect(await tab.evaluate('card.replica().readyState')).toBe(3)
        // The picture's line is opened by the fallback itself, at that moment.
        await tab.until('card.stream() !== undefined && card.stream().readyState !== 3', 'the picture line dialed on fallback')
        // The picture's own page calls (listAgents) have no API behind this fixture; only the replica's are judged.
        const thrown = tab.problems.filter((problem) => (problem.kind === 'exception' || problem.kind === 'rejection') && /replica|rrweb|Replayer/i.test(problem.text))
        expect(thrown).toEqual([])
      } finally {
        await tab.close()
      }
    }, 60_000)

    const mountCopy = async (tab: Tab): Promise<void> => {
      await tab.evaluate('card.replica().open()')
      const snapshot = snapshotChunks(1, JSON.stringify(syntheticSnapshot(null, Date.now())))
      for (const message of [hello(1, 390, 700), ...snapshot]) await tab.evaluate(`card.replica().receive(${JSON.stringify(message)})`)
      await tab.until('card.face() === "native" && card.stageShown()', 'the copy is drawn')
    }

    // 划不动 (owner, 2026-12-01): a real finger drag, against a Mac that echoes every
    // position a round trip later. Before the fix the copy was pulled back to the
    // echoes mid-drag (124 -> 27) and the Mac was left somewhere else.
    it('a finger drag scrolls the copy natively: it never jumps back to an echo, and the Mac ends where the finger did', async () => {
      const tab = await browser.open(PHONE)
      try {
        await openCard(tab)
        await tab.until('card.replica() !== undefined', 'the replica line dialed')
        await mountCopy(tab)
        await tab.evaluate('card.watchScroll(); card.echoMac(150, 0)')
        await tab.cdp.send('Input.synthesizeScrollGesture', { x: 195, y: 350, yDistance: -400, gestureSourceType: 'touch', speed: 800 }, 20_000)
        await new Promise((done) => setTimeout(done, 1500))
        const trace = await tab.evaluate<number[]>('card.trace')
        const finalY = await tab.evaluate<number>('card.scrollY()')
        const sent = await tab.evaluate<{ y: number }[]>('card.replica().sent.filter((m) => m.t === "rscroll")')
        process.stdout.write(`replica finger drag: trace ${JSON.stringify(trace)}, sent ${JSON.stringify(sent.map((m) => m.y))}\n`)
        expect(finalY).toBeGreaterThan(300)
        const backwards = trace.slice(1).filter((y, n) => y < trace[n] - 2)
        expect(backwards).toEqual([])
        expect(sent.map((m) => m.y)).toEqual([...sent.map((m) => m.y)].sort((a, b) => a - b))
        expect(sent.at(-1)?.y).toBe(finalY)
        expect(await tab.evaluate('card.face()')).toBe('native')
      } finally {
        await tab.close()
      }
    }, 60_000)

    // 黑屏或白屏 (owner, 2026-12-01): a replica that never comes is the picture, never an empty card.
    it('a replica line that never says hello is the picture after eight silent seconds, said why; the replica line closes', async () => {
      const tab = await browser.open(PHONE)
      try {
        await openCard(tab)
        await tab.until('card.replica() !== undefined', 'the replica line dialed')
        const dialed = Date.now()
        await tab.evaluate('card.replica().open()')
        expect(await tab.evaluate('card.badge()')).toBe('画面 · 载入中')
        await tab.until('card.face() === "picture"', 'the picture after the bound', 14000)
        const waited = Date.now() - dialed
        expect(waited).toBeGreaterThan(7000)
        expect(waited).toBeLessThan(12500)
        expect(await tab.evaluate('card.badge()')).toBe('画面 · 原生载入超时')
        expect(await tab.evaluate('card.replica().readyState')).toBe(3)
        await tab.until('card.stream() !== undefined && card.stream().readyState !== 3', 'the picture line dialed on fallback')
        // Not dialled again: the replica is not there on this line.
        await new Promise((done) => setTimeout(done, 1500))
        expect(await tab.evaluate('card.replicaLines()')).toBe(1)
      } finally {
        await tab.close()
      }
    }, 30_000)

    it('a replica line that fails before a copy is drawn is the picture at once, said why', async () => {
      const tab = await browser.open(PHONE)
      try {
        await openCard(tab)
        await tab.until('card.replica() !== undefined', 'the replica line dialed')
        await tab.evaluate('card.replica().fail()')
        await tab.until('card.face() === "picture"', 'the picture at once', 1000)
        expect(await tab.evaluate('card.badge()')).toBe('画面 · 原生线路未接通')
        await tab.until('card.stream() !== undefined && card.stream().readyState !== 3', 'the picture line dialed on fallback')
        await new Promise((done) => setTimeout(done, 1500))
        expect(await tab.evaluate('card.replicaLines()')).toBe(1)
        expect(await tab.evaluate('card.face()')).toBe('picture')
      } finally {
        await tab.close()
      }
    }, 30_000)

    it('a drawn copy that loses its line is the picture at once, and stays the picture while the line is dialled again', async () => {
      const tab = await browser.open(PHONE)
      try {
        await openCard(tab)
        await tab.until('card.replica() !== undefined', 'the replica line dialed')
        await mountCopy(tab)
        await tab.evaluate('card.replica().close()')
        await tab.until('card.face() === "picture"', 'the picture at once', 1000)
        expect(await tab.evaluate('card.badge()')).toMatch(/^画面 · 原生线路断开(?: · \d+(?:\.\d)? (?:B|KB|MB))?$/)
        await tab.until('card.stream() !== undefined && card.stream().readyState !== 3', 'the picture line dialed on fallback')
        // The redial (1 s): a second replica line, and the card never blank meanwhile.
        await tab.until('card.replicaLines() === 2', 'the replica line dialed again', 4000)
        expect(await tab.evaluate('card.face()')).toBe('picture')
        // The new line draws a copy: native again, and the picture's line goes. The
        // count began again with the redial (replica-traffic.ts).
        await mountCopy(tab)
        expect(await tab.evaluate('card.badge()')).toMatch(/^原生(?: · \d+(?:\.\d)? (?:B|KB|MB))?$/)
      } finally {
        await tab.close()
      }
    }, 30_000)

    it('with the flag off opens no replica line and shows no badge', async () => {
      const tab = await browser.open(PHONE)
      try {
        await openCard(tab, '?off')
        await tab.until('card.stream() !== undefined', 'the picture line dialed')
        await new Promise((done) => setTimeout(done, 1000))
        expect(await tab.evaluate('card.sockets.map((s) => new URL(s.url).pathname)')).toEqual(['/api/browser/r1/stream'])
        expect(await tab.evaluate('card.badge()')).toBeNull()
        expect(await tab.evaluate('card.face()')).toBe('off')
      } finally {
        await tab.close()
      }
    }, 30_000)
  })
})
