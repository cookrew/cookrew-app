// A PAGE REPLICA IS DRAWN BEFORE ITS PICTURES ARRIVE, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1; QA 2026-12-01 P1).
//
// The card is a HeadlessInstance showing a page with an <img>, a <style> rule
// that paints a background and an inline-style background. The phone's real run
// (replica-run.ts) reads its replica over the real /replica socket, but every
// `…/replica/res` answer is HELD for HOLD_MS from the first ask: a slow line.
// Proven: the copy is native while not one picture has been answered (the img
// is the 1x1 placeholder, the inline background `none`), and once the bytes come
// each is put in: the image decodes from a blob: URL, both backgrounds are blobs.
//
// The phone is there before the page loads its pictures (the card starts on a
// blank page and goes to the picture page once the phone's copy is up): the
// Mac serves only bytes it watched the page load (replica-fetch.ts), never a
// picture loaded before anyone watched.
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
/** How long the Mac's route sits on every picture, from the first ask. */
const HOLD_MS = 3000
/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const SITE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pictures</title>
<style>.t{background-image:url(/site/t.png);width:40px;height:40px}</style>
<img id="pic" src="/site/pic.png" width="40" height="40"><div class="t"></div>
<div id="inl" style="background-image:url(/site/i.png);width:40px;height:40px"></div>`

describe.skipIf(!enabled)('a page replica drawn before its pictures, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-fast-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let browser: Browser
  let route: ReplicaRoute
  let firstAsk: number | null = null
  let released = 0

  beforeAll(async () => {
    const bundle = (await build({ entryPoints: ['tests/support/replica-resources-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].contents
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: { lingerMs: 0 }
    })
    const serve = (request: http.IncomingMessage, response: http.ServerResponse): void => {
      void route.serveResource(request, response).then((handled) => {
        if (handled) return
        const url = new URL(request.url ?? '/', 'http://x')
        if (url.pathname === '/site/page') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SITE)
        if (url.pathname === '/site/blank') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Blank</title><p>blank</p>')
        if (/^\/site\/(pic|t|i)\.png$/.test(url.pathname)) return void response.writeHead(200, { 'content-type': 'image/png' }).end(PNG)
        if (url.pathname === '/phone.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
        if (url.pathname === '/phone') {
          return void response
            .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            .end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}#stage{width:390px;height:844px}</style><div id="stage"></div><script src="/phone.js"></script>')
        }
        response.writeHead(404).end()
      })
    }
    server = http.createServer((request, response) => {
      if (!(request.url ?? '').includes('/replica/res')) return serve(request, response)
      // A slow line: every picture is answered HOLD_MS after the first one was asked.
      firstAsk ??= Date.now()
      setTimeout(
        () => {
          released += 1
          serve(request, response)
        },
        Math.max(0, firstAsk + HOLD_MS - Date.now())
      )
    })
    const upgrade = dispatchUpgrade(route, (_request, socket) => socket.destroy())
    server.on('upgrade', (request: http.IncomingMessage, socket: Duplex) => upgrade(request, socket))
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

  it('is native while no picture has been answered, and each picture is put in when it comes', async () => {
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
      const pageNativeAt = Date.now()
      const atNative = released
      const { startedAt, nativeAt } = await phone.evaluate<{ startedAt: number; nativeAt: number }>('replica.timing()')
      // The copy, drawn with placeholders: the picture's box is there, nothing broken, nothing waited on.
      const early = await phone.until<{ src: string; complete: boolean; naturalWidth: number }>(
        '(() => { const i = replica.image(); return i && i.src ? i : null })()',
        'the copy’s image is built'
      )
      const inlineEarly = await phone.evaluate<string | null>('replica.bg("#inl")')
      const stillHeld = released

      const image = await phone.until<{ src: string; complete: boolean; naturalWidth: number }>(
        '(() => { const i = replica.image(); return i && i.src.startsWith("blob:") && i.complete && i.naturalWidth > 0 ? i : null })()',
        'the picture is put in and decodes'
      )
      const pictured = Date.now()
      const ruleBg = await phone.until<string>('(() => { const b = replica.bg(".t"); return b && b.includes("blob:") ? b : null })()', 'the style rule’s background is a blob')
      const inlineBg = await phone.until<string>('(() => { const b = replica.bg("#inl"); return b && b.includes("blob:") ? b : null })()', 'the inline background is a blob')
      const asked = firstAsk ?? Number.NaN
      process.stdout.write(
        `replica fast mount: native ${nativeAt - startedAt} ms after start, first picture asked at ${asked - startedAt} ms, ` +
          `pictures answered from ${asked + HOLD_MS - startedAt} ms, image decoded at ${pictured - startedAt} ms; ` +
          `mount ${asked + HOLD_MS - nativeAt} ms before the pictures could have arrived (answered at native: ${atNative})\n`
      )

      expect(atNative).toBe(0)
      expect(stillHeld).toBe(0)
      expect(nativeAt).toBeLessThan(asked + HOLD_MS)
      // The picture page's copy too was up before a picture could have been answered.
      expect(pageNativeAt).toBeLessThan(asked + HOLD_MS)
      expect(early.src).toMatch(/^data:image\/gif;base64,/)
      expect(inlineEarly).toBe('none')
      expect(image.naturalWidth).toBe(1)
      expect(ruleBg).toMatch(/^url\("blob:/)
      expect(inlineBg).toMatch(/^url\("blob:/)
      // The phone asked the Mac's route for the bytes, never the site.
      const paths = phone.requests.map((request) => new URL(request.url, origin).pathname)
      expect(paths.filter((one) => one.startsWith('/site/'))).toEqual([])
      expect(paths.filter((one) => one.endsWith('/replica/res')).length).toBeGreaterThanOrEqual(3)
    } finally {
      await phone.close()
    }
  }, 60_000)
})
