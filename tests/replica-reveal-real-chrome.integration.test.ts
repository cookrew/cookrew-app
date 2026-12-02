// "SHOW PASSWORD" ON A WATCHED CARD, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02, blocking: password -> text sent the value in the clear. A
// real card Chrome with a password field, the real recorder, route and socket,
// a phone's real run in a second Chrome, and a plain watcher on the same line
// that keeps every byte the Mac sends. The sentinel is typed while the field is
// a password, then the page reveals it (type=text), types more, echoes it, and a
// recovery snapshot of the same document is forced: the sentinel is in no
// message at all, the phone's copy still shows a masked password field, an edit
// from the phone lands on the real value, and nothing on the Mac logged it.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { joinSnapshot, type ReplicaDown, type ReplicaSnapshot } from '../src/shared/replica-wire'
import { launchBrowser, type Browser } from './support/chrome-driver'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const PHONE = { width: 390, height: 844, mobile: true }
const CARD = 'card-1'
const SENTINEL = 'Zq9-SENTINEL-pw-41'

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title>
<label>Password <input id="pw" name="pw" type="password" value=""></label>
<label>Code <input id="otp" type="text" value=""></label>
<p id="echo">-</p>`

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(40)
  }
}

describe.skipIf(!enabled)('show password on a watched card, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-reveal-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let browser: Browser
  let route: ReplicaRoute

  beforeAll(async () => {
    const bundle = (await build({ entryPoints: ['tests/support/replica-resources-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].contents
    route = createReplicaRoute({ getInstance: async () => instance, enabled: () => true, paired: (token) => token === 'tok', replicaOn: () => true, hub: { lingerMs: 0 } })
    server = http.createServer((request, response) => {
      void route.serveResource(request, response).then((handled) => {
        if (handled) return
        if (request.url === '/signin') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE)
        if (request.url === '/phone.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
        if (request.url === '/phone') {
          return void response
            .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            .end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}#stage{width:390px;height:844px}</style><div id="stage"></div><script src="/phone.js"></script>')
        }
        response.writeHead(404).end()
      })
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: PHONE.width,
      height: PHONE.height,
      tabs: [{ id: 'tab-a', url: `${origin}/signin`, title: '' }],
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

  it('the sentinel is in no message after the field is revealed, typed, echoed and snapshot again; an edit still lands; nothing logged it', async () => {
    const logged: string[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
    }
    try {
      await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the card page loads')
      const wire: string[] = []
      const said: ReplicaDown[] = []
      const watcher = new WebSocket(`ws://${origin.slice('http://'.length)}/api/browser/${CARD}/replica?token=tok`)
      watcher.addEventListener('message', (event) => {
        wire.push(String(event.data))
        said.push(JSON.parse(String(event.data)) as ReplicaDown)
      })
      const phone = await browser.open(PHONE)
      await phone.goto(`${origin}/phone`)
      await phone.evaluate(`replica.start(${JSON.stringify(CARD)}, 'tok')`)
      await phone.until(`replica.phase().kind === 'native' && replica.field('#pw') !== null`, 'the copy is drawn')

      const type = (value: string): Promise<unknown> =>
        instance.evaluate(`(() => { const f = document.getElementById('pw'); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
      // Typed while a password.
      await type(SENTINEL)
      await sleep(150)
      // Show password, type on, echo it on the page.
      await instance.evaluate(`document.getElementById('pw').type = 'text'`)
      await sleep(100)
      await type(`${SENTINEL}X`)
      await instance.evaluate(`document.getElementById('echo').textContent = 'You typed ' + document.getElementById('pw').value`)
      await sleep(150)
      // Another field turns secret: the Mac asks for a recovery snapshot of this same document, pw revealed in it.
      const gensBefore = Math.max(...said.filter((m) => m.t === 'rhello').map((m) => m.gen))
      await instance.evaluate(`document.getElementById('otp').setAttribute('autocomplete', 'one-time-code')`)
      const fresh = (await until(() => {
        const gen = Math.max(...said.filter((m) => m.t === 'rhello' && m.picture !== true).map((m) => m.gen))
        return gen > gensBefore && joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === gen), gen) !== null ? gen : null
      }, 'a recovery snapshot of the same document')) as number
      const snapshot = joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === fresh), fresh) as string
      // The revealed field in the recovery snapshot: a password again, masked to its length.
      expect(snapshot).toContain(`"value":"${'•'.repeat(SENTINEL.length + 1)}"`)
      expect(snapshot).toMatch(/"type":"password","name":"pw"|"name":"pw","type":"password"/)

      // The phone's copy came back native, the field a password with dots.
      const field = await phone.until<{ value: string; type: string }>(
        `(() => { const f = replica.field('#pw'); return replica.phase().kind === 'native' && f && f.value.length > 0 ? f : null })()`,
        'the copy shows the field masked'
      )
      expect(field).toEqual({ value: '•'.repeat(SENTINEL.length + 1), type: 'password' })

      // An edit from the phone: its value is the mask with one more letter; the page gets exactly that letter.
      const events = JSON.parse(snapshot) as { type: number; data: { node: unknown } }[]
      const find = (node: unknown): number | null => {
        const one = node as { id?: number; attributes?: Record<string, unknown>; childNodes?: unknown[] }
        if (one.attributes?.name === 'pw' && typeof one.id === 'number') return one.id
        for (const child of one.childNodes ?? []) {
          const hit = find(child)
          if (hit !== null) return hit
        }
        return null
      }
      const id = find(events.find((one) => one.type === 2)?.data.node)
      expect(id).not.toBeNull()
      watcher.send(JSON.stringify({ t: 'rintent', gen: fresh, aid: 1, kind: 'input', id, value: `${'•'.repeat(SENTINEL.length + 1)}Z` }))
      await until(async () => (await instance.evaluate(`document.getElementById('pw').value`)) === `${SENTINEL}XZ`, 'the edit lands on the real value')

      await sleep(300)
      const everything = wire.join('\n')
      process.stdout.write(`replica reveal: ${wire.length} messages (${everything.length} B) sent to a viewer, sentinel in ${wire.filter((text) => text.includes(SENTINEL)).length}\n`)
      expect(everything).not.toContain(SENTINEL)
      expect(everything).not.toContain('Zq9-SENTINEL')
      expect(logged.join('\n')).not.toContain(SENTINEL)
      watcher.close()
      await phone.close()
    } finally {
      vi.restoreAllMocks()
    }
  }, 90_000)
})
