// A REF'S BYTES COME ONLY FROM WHAT THE CARD PAGE ITSELF LOADED, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// The fetcher (main/replica/replica-fetch.ts) once fell back to
// Network.loadNetworkResource for any URL a ref named. That loader does not
// apply the page's Content-Security-Policy and does not care whether the page
// ever loaded the URL: a CSP-blocked picture, or a data-src the page never
// loaded (a private image, a GET with side effects), was fetched by the card's
// Chrome with the owner's cookies the moment a phone asked. Here the site
// counts every request it gets, and a phone's ask must add none: a picture the
// page loaded is read back from Chrome, and anything else gives nothing.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { startReplicaFetcher, type ReplicaFetcher } from '../src/main/replica/replica-fetch'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const CSS = '.b{background-image:url(/site/bg.png)}'

describe.skipIf(!enabled)('the replica fetcher in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-fetch-'))
  const hits: string[] = []
  let server: http.Server
  let port = 0
  let origin = ''
  /** The same server under another origin: the page's policy blocks pictures from it. */
  let other = ''
  let instance: HeadlessInstance
  let fetcher: ReplicaFetcher

  const page = (): string => `<!doctype html><meta charset="utf-8"><title>Fetch</title>
<link rel="stylesheet" href="/site/s.css">
<img id="pic" src="/site/pic.png" width="10" height="10">
<img id="blocked" src="${other}/site/blocked.png" width="10" height="10">
<img id="lazy" data-src="/site/private.png" width="10" height="10">
<img id="later" data-src="/site/delete?account=1" width="10" height="10">
<div class="b" style="width:10px;height:10px"></div>`

  const count = (pathname: string): number => hits.filter((hit) => hit === pathname).length
  const settle = async (): Promise<void> => {
    const deadline = Date.now() + 20_000
    while ((await instance.evaluate('document.readyState')) !== 'complete' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
  }

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://x')
      hits.push(url.pathname + url.search)
      if (url.pathname === '/site/page') {
        return void response
          .writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': `img-src 'self'; style-src 'self'`
          })
          .end(page())
      }
      if (url.pathname === '/site/pic.png' || url.pathname === '/site/bg.png' || url.pathname === '/site/blocked.png' || url.pathname === '/site/private.png' || url.pathname === '/site/late.png') {
        return void response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(PNG)
      }
      if (url.pathname === '/site/s.css') return void response.writeHead(200, { 'content-type': 'text/css' }).end(CSS)
      if (url.pathname === '/site/delete') return void response.writeHead(200, { 'content-type': 'image/png' }).end(PNG)
      if (url.pathname === '/site/data.json') return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"secret":"s3cret"}')
      response.writeHead(404).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    origin = `http://127.0.0.1:${port}`
    other = `http://localhost:${port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `${origin}/site/page`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    await settle()
    // The phone comes after the page loaded, as it does in life: nothing it loaded was watched.
    const cdp = instance.replicaTarget()
    if (cdp === null) throw new Error('no page target')
    fetcher = await startReplicaFetcher(cdp)
  }, 60_000)

  afterAll(async () => {
    await fetcher?.stop()
    await instance?.stop()
    await new Promise<void>((resolve) => server?.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  it('a picture and a stylesheet the page loaded before the phone came are a gap: no request of any kind is made for them', async () => {
    const before = hits.length
    expect(await fetcher.fetch('/site/pic.png')).toEqual({ kind: 'none' })
    expect(await fetcher.fetch(`${origin}/site/s.css`)).toEqual({ kind: 'none' })
    expect(await fetcher.fetch('/site/bg.png')).toEqual({ kind: 'none' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(hits.slice(before)).toEqual([])
    expect(count('/site/pic.png')).toBe(1)
    expect(count('/site/s.css')).toBe(1)
  })

  it('a picture and a stylesheet the page loads while the phone watches are read back, with no second request', async () => {
    await instance.evaluate(`(() => {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/site/s.css?v=2'; document.head.append(l);
      const i = new Image(); i.src = '/site/pic.png?v=2'; document.body.append(i); return true })()`)
    // The phone asks after the copy showed the change, so after the page started loading it.
    const deadline = Date.now() + 5000
    while ((count('/site/s.css?v=2') === 0 || count('/site/pic.png?v=2') === 0) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
    const sheet = await fetcher.fetch('/site/s.css?v=2')
    expect(sheet.kind).toBe('ok')
    expect(sheet.kind === 'ok' ? sheet.body.toString('utf8') : '').toBe(CSS)
    expect(sheet.kind === 'ok' ? sheet.type : '').toBe('text/css')
    expect(await fetcher.fetch(`${origin}/site/pic.png?v=2`)).toEqual({ kind: 'ok', body: PNG, type: 'image/png' })
    expect(count('/site/s.css?v=2')).toBe(1)
    expect(count('/site/pic.png?v=2')).toBe(1)
  })

  it('a picture the page’s policy blocked is never fetched, before or after the phone came', async () => {
    expect(count('/site/blocked.png')).toBe(0)
    expect(await fetcher.fetch(`${other}/site/blocked.png`)).toEqual({ kind: 'none' })
    await instance.evaluate(`(() => { const i = new Image(); i.src = ${JSON.stringify(`${other}/site/blocked.png?again=1`)}; document.body.append(i); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await fetcher.fetch(`${other}/site/blocked.png?again=1`)).toEqual({ kind: 'none' })
    expect(hits.filter((hit) => hit.startsWith('/site/blocked.png'))).toEqual([])
  })

  it('a data-src the page never loaded (a private picture, a GET that does something) is never fetched', async () => {
    expect(await fetcher.fetch('/site/private.png')).toEqual({ kind: 'none' })
    expect(await fetcher.fetch('/site/delete?account=1')).toEqual({ kind: 'none' })
    expect(await fetcher.fetch(`${origin}/site/delete?account=1`)).toEqual({ kind: 'none' })
    expect(count('/site/private.png')).toBe(0)
    expect(count('/site/delete?account=1')).toBe(0)
  })

  it('a picture the page loads while the phone watches is read back too, still with no second request', async () => {
    await instance.evaluate(`(() => { const i = new Image(); i.src = '/site/late.png'; document.body.append(i); return true })()`)
    const deadline = Date.now() + 5000
    while (count('/site/late.png') === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await fetcher.fetch('/site/late.png')).toEqual({ kind: 'ok', body: PNG, type: 'image/png' })
    expect(count('/site/late.png')).toBe(1)
  })

  it('what the page fetched as data is not a picture: a JSON answer is never served', async () => {
    await instance.evaluate(`fetch('/site/data.json').then((r) => r.text())`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await fetcher.fetch('/site/data.json')).toEqual({ kind: 'none' })
    expect(count('/site/data.json')).toBe(1)
  })
})
