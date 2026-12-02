// A REPLICA'S PICTURES, CARD CHROME TO PHONE CHROME, WITH NO SITE URL ON THE PHONE (COOKREW_REAL_CHROME_TEST=1).
//
// The card is a HeadlessInstance showing a page with an <img> and a stylesheet
// whose rule paints a background. Its replica is read over the real /replica
// socket by the phone's real run (replica-run.ts) in a second Chrome, which
// fetches every ref on the real `…/replica/res` route (replica-res-route.ts),
// draws the copy in the sandboxed host whose policy loads only blob:/data:, and
// so draws the picture only if the tunnel carried it. Proven: the image decodes
// (naturalWidth > 0) from a blob: URL, the stylesheet's background is a blob:,
// a link is inert, and the phone's tab never asked the site for anything.
//
// The phone is there before the page loads (the card starts blank and goes to
// the page once the copy is up): the Mac serves only bytes it watched the page
// load (replica-fetch.ts). The page also names a picture its own policy blocks
// and a data-src it never loads; the phone's copy names both as refs, and the
// site must never be asked for either, by anyone.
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
import { REPLICA_INERT_LINK } from '../src/shared/replica-resources'
import { launchBrowser, type Browser } from './support/chrome-driver'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const PHONE = { width: 390, height: 844, mobile: true }
const CARD = 'card-1'
/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const site = (other: string): string => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pictures</title>
<link rel="stylesheet" href="/site/s.css"><img id="pic" src="/site/pic.png" width="40" height="40"><div class="b" style="width:40px;height:40px"></div>
<img id="blocked" src="${other}/site/blocked.png" width="10" height="10"><img id="lazy" data-src="/site/private.png" width="10" height="10">
<a id="out" href="/site/logout">out</a>`

describe.skipIf(!enabled)('a page replica’s pictures in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-res-'))
  const siteHits: string[] = []
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let browser: Browser
  let route: ReplicaRoute
  /** The socket URLs the phone opened (path and query). */
  const upgrades: string[] = []

  beforeAll(async () => {
    const bundle = (await build({ entryPoints: ['tests/support/replica-resources-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].contents
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: { lingerMs: 0 }
    })
    server = http.createServer((request, response) => {
      void route.serveResource(request, response).then((handled) => {
        if (handled) return
        const url = new URL(request.url ?? '/', 'http://x')
        if (url.pathname.startsWith('/site/')) siteHits.push(`${request.headers['user-agent']?.includes('Headless') ? 'card' : 'other'} ${url.pathname}`)
        if (url.pathname === '/site/page') {
          // Pictures only from this origin: the same server under `localhost` is blocked.
          return void response
            .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "img-src 'self'" })
            .end(site(origin.replace('127.0.0.1', 'localhost')))
        }
        if (url.pathname === '/site/blank') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Blank</title><p>blank</p>')
        if (['/site/pic.png', '/site/bg.png', '/site/blocked.png', '/site/private.png'].includes(url.pathname)) return void response.writeHead(200, { 'content-type': 'image/png' }).end(PNG)
        if (url.pathname === '/site/s.css') return void response.writeHead(200, { 'content-type': 'text/css' }).end('.b{background-image:url(/site/bg.png)}')
        if (url.pathname === '/phone.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
        if (url.pathname === '/phone') {
          return void response
            .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            .end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}#stage{width:390px;height:844px}</style><div id="stage"></div><script src="/phone.js"></script>')
        }
        response.writeHead(404).end()
      })
    })
    const upgrade = dispatchUpgrade(route, (_request, socket) => socket.destroy())
    server.on('upgrade', (request: http.IncomingMessage, socket: Duplex) => {
      upgrades.push(request.url ?? '')
      upgrade(request, socket)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: PHONE.width,
      height: PHONE.height,
      tabs: [{ id: 'tab-a', url: `${origin}/site/blank`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    browser = await launchBrowser()
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await browser?.close()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('the image and the stylesheet’s background render in the copy from blob: URLs; the phone never asks the site', async () => {
    const deadline = Date.now() + 20_000
    while ((await instance.evaluate('document.readyState')) !== 'complete' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    const phone = await browser.open(PHONE)
    try {
      await phone.goto(`${origin}/phone`)
      await phone.evaluate(`replica.start(${JSON.stringify(CARD)}, 'tok')`)
      await phone.until('replica.phase().kind === "native"', 'the copy is mounted')
      // Now, with the phone watching, the card goes to the page with pictures.
      await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/site/page`)}`)
      await phone.until('replica.phase().kind === "native" && replica.image() !== null', 'the picture page’s copy is mounted')
      // This Chrome can open gzip, so it asked for it, and the copy it drew came compressed from the Mac.
      expect(upgrades.map((url) => new URL(url, origin).searchParams.get('enc'))).toEqual(['gzip'])
      const sent = route.hubOf(CARD)?.session.replay('gzip') ?? []
      expect(sent.filter((m) => m.t === 'rsnap').map((m) => (m.t === 'rsnap' ? m.enc : null))).toEqual(['gzip'])
      const image = await phone.until<{ src: string; complete: boolean; naturalWidth: number }>(
        '(() => { const i = replica.image(); return i && i.complete && i.naturalWidth > 0 ? i : null })()',
        'the picture decodes in the copy'
      )
      expect(image.src).toMatch(/^blob:/)
      expect(image.naturalWidth).toBe(1)
      expect(await phone.until<string>('(() => { const b = replica.background(); return b && b.includes("blob:") ? b : null })()', 'the background is a blob')).toMatch(
        /^url\("blob:/
      )
      expect(await phone.evaluate('replica.link()')).toBe(REPLICA_INERT_LINK)

      // The phone's tab asked the Mac's route for bytes, and nothing of the site's.
      const asked = phone.requests.map((request) => new URL(request.url, origin).pathname)
      expect(asked.filter((one) => one.startsWith('/site/'))).toEqual([])
      expect(asked.filter((one) => one.endsWith('/replica/res')).length).toBeGreaterThanOrEqual(2)
      // The card fetched the logout link never: only what the page itself loads was read.
      expect(siteHits.some((hit) => hit.endsWith('/site/logout'))).toBe(false)
      // The picture the page's policy blocked, and the data-src it never loaded: the site is never asked, by anyone.
      const blocked = await phone.evaluate<string | null>("(() => { const f = document.querySelector('#stage iframe')?.contentDocument?.querySelector('iframe')?.contentDocument; return f?.querySelector('#blocked')?.getAttribute('src') ?? null })()")
      expect(blocked ?? '').not.toContain('localhost')
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(siteHits.filter((hit) => hit.endsWith('/site/blocked.png') || hit.endsWith('/site/private.png'))).toEqual([])
      process.stdout.write(`replica resources: image ${image.naturalWidth}px from ${image.src.slice(0, 20)}…, site hits ${JSON.stringify(siteHits)}\n`)
    } finally {
      await phone.close()
    }
  }, 60_000)
})
