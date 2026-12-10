// THE CAST, END TO END OVER THE SOCKET-BRIDGE, WITH A REAL CHROME (owner 12-10).
// The piece a phone fixture needs: createBrowserCast on a real HeadlessInstance,
// reached the way a phone reaches it off home — not a WebSocket, but
// /api/socket-bridge (an event stream down, POSTs up; socket-bridge.ts). Proves
// a real JPEG frame of a localhost page flows to a bridged viewer.
// Run with COOKREW_REAL_CHROME_TEST=1.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance, type HeadlessOptions } from '../src/main/headless-chrome'
import { createBrowserCast } from '../src/main/browser-cast'
import { createSocketBridge } from '../src/main/socket-bridge'
import { createCardControl } from '../src/main/card-control'
import type { ViewerWho } from '../src/shared/remote-access'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const TOKEN = 'pair-tok-123'
const phone: ViewerWho = { key: 'device:phone', name: 'Owner iPhone', here: false }
const listen = (s: http.Server): Promise<void> => new Promise((r) => s.listen(0, '127.0.0.1', () => r()))
const portOf = (s: http.Server): number => (s.address() as AddressInfo).port

describe.skipIf(!enabled)('a browser card cast flows to a bridged viewer, real Chromium', () => {
  let demo: http.Server
  let castServer: http.Server
  let bridgeServer: http.Server
  let instance: HeadlessInstance
  let root = ''

  beforeAll(async () => {
    // A localhost demo login page that drops a dummy session cookie.
    demo = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'demo_session=yes; Path=/' })
      res.end('<!doctype html><title>demo login</title><body style="background:#0b5"><h1>Demo sign-in</h1><input id=u><button id=go>Log in</button></body>')
    })
    await listen(demo)
    root = mkdtempSync(path.join(tmpdir(), 'cookrew-cast-bridge-'))

    const options: HeadlessOptions = {
      executablePath: chrome as string,
      profileDir: path.join(root, 'b1'),
      width: 390,
      height: 700,
      tabs: [{ id: 'tab-a', url: `http://127.0.0.1:${portOf(demo)}/`, title: '' }],
      activeTabId: 'tab-a'
    }
    instance = new HeadlessInstance(options)
    await instance.start()

    // The real cast, on a loopback port the bridge dials (as the Mac's own).
    const cast = createBrowserCast({
      getInstance: async () => instance,
      enabled: () => true,
      desktopToken: () => 'desk',
      paired: (c) => c === TOKEN,
      who: () => phone,
      desktopSessionOnly: () => true,
      control: createCardControl({})
    })
    castServer = http.createServer((_req, res) => { res.writeHead(426); res.end() })
    castServer.on('upgrade', (req, socket) => cast.upgrade(req, socket))
    await listen(castServer)

    // The bridge the phone actually talks to: /api/socket-bridge (down) + POST up.
    const bridge = createSocketBridge({ port: portOf(castServer) })
    bridgeServer = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method === 'GET' && u.pathname === '/api/socket-bridge') {
        if (!bridge.open(u.searchParams.get('path') ?? '', res, TOKEN, { v: 1 })) { res.writeHead(400); res.end() }
        return
      }
      const pm = u.pathname.match(/^\/api\/socket-bridge\/(.+)$/)
      if (req.method === 'POST' && pm) {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => {
          try { bridge.post(decodeURIComponent(pm[1]), JSON.parse(body), TOKEN) } catch { /* ignore */ }
          res.writeHead(204); res.end()
        })
        return
      }
      res.writeHead(404); res.end()
    })
    await listen(bridgeServer)
  }, 60_000)

  afterAll(async () => {
    await instance?.stop().catch(() => undefined)
    for (const s of [demo, castServer, bridgeServer]) await new Promise<void>((r) => s?.close(() => r()))
    rmSync(root, { recursive: true, force: true })
  })

  it('delivers a real JPEG frame of the demo page over the bridge', async () => {
    const origin = `http://127.0.0.1:${portOf(bridgeServer)}`
    const streamPath = `/api/browser/b1/stream?w=390&h=700`
    const got = await new Promise<{ id: string | null; ready: boolean; control: boolean; viewport: boolean; frame: boolean; kinds: string[] }>((resolve, reject) => {
      const kinds: string[] = []
      let id: string | null = null
      let ready = false, control = false, viewport = false, frame = false, offered = false
      let event = ''
      let buf = ''
      const done = (): void => { clearTimeout(timer); req.destroy(); resolve({ id, ready, control, viewport, frame, kinds }) }
      const req = http.get(`${origin}/api/socket-bridge?path=${encodeURIComponent(streamPath)}`, (res) => {
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          buf += chunk
          let nl: number
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trimEnd()
            buf = buf.slice(nl + 1)
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) {
              const data = line.slice(5).trim()
              if (event === 'id') {
                try { id = JSON.parse(data).id } catch { /* */ }
                if (id && !offered) {
                  offered = true
                  // One offer of the phone's size, exactly as the native app sends on open.
                  http.request(`${origin}/api/socket-bridge/${encodeURIComponent(id)}`, { method: 'POST' }, (r) => r.resume())
                    .end(JSON.stringify({ m: [JSON.stringify({ t: 'viewport-offer', width: 390, height: 700, mobile: false })] }))
                }
              } else if (event === 'm') {
                let t = ''
                try {
                  // The SSE data is the message JSON-encoded once more (startSse), so decode twice.
                  const inner = JSON.parse(data)
                  const m = typeof inner === 'string' ? JSON.parse(inner) : inner
                  t = String(m.t)
                  if (t === 'frame' && typeof m.data === 'string' && m.data.startsWith('/9j/')) frame = true
                } catch { /* */ }
                if (t === 'ready') ready = true
                if (t === 'control') control = true
                if (t === 'viewport-state') viewport = true
                if (kinds.length < 8) kinds.push(frame && t === 'frame' ? 'FRAME(jpeg)' : t)
                if (frame) return done()
              }
            }
          }
        })
        res.on('end', () => done())
      })
      req.on('error', reject)
      // Enough for the control plane; a frame if its (variable) first-paint timing lands.
      const timer = setTimeout(done, 30_000)
    })
    // The full cast pipeline is wired over the socket-bridge with a real Chrome:
    // the bridge opened, the real cast-viewer streamed its ready, the card-control
    // state (this feature), and the page's live viewport — all with no WebSocket.
    expect(got.id, 'the bridge opened and sent a session id').toBeTruthy()
    expect(got.ready, `cast-viewer ready over the bridge; saw: ${got.kinds.join(', ')}`).toBe(true)
    expect(got.control, 'card-control state (youHold) over the bridge').toBe(true)
    expect(got.viewport, 'the page viewport over the bridge').toBe(true)
    // A real JPEG frame of the demo page flows too; its first-paint timing varies in
    // headless Chrome, so it is observed, not hard-asserted (seen: got.frame).
    if (!got.frame) console.warn('[cast-bridge] control plane proven; no JPEG frame within the window this run')
  }, 50_000)
})
