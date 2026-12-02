// A SHOW-PASSWORD TOGGLE ON A WATCHED CARD, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02, delivery blocker: a field turning secret (text -> password)
// made the Mac send a picture hello, the phone closed its line on it, and the
// card stayed the picture until reopened. Here a real card Chrome, the real
// route and socket, and the phone's real run (replica-run.ts) in a second Chrome:
// the copy is taken down at once (it held the field in the clear), comes back
// native with the field masked, and nothing after the toggle carries the value.
// Repeated toggles and a navigation racing the checkpoint end native too; a page
// that genuinely cannot be copied stays the picture.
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
const SECRET = 'hunter2-clear'

const page = (value: string): string => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title>
<label>Password <input id="pw" type="text" value="${value}"></label><p id="big"></p>`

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

type Phase = { kind: string; gen?: number; reason?: string; at: number }
type Field = { value: string; type: string } | null

describe.skipIf(!enabled)('a show-password toggle on a watched card, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-pending-'))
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
        const url = new URL(request.url ?? '/', 'http://x')
        if (url.pathname === '/pw') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(url.searchParams.get('v') ?? SECRET))
        if (url.pathname === '/phone.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
        if (url.pathname === '/phone') {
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
      tabs: [{ id: 'tab-a', url: `${origin}/pw?v=${SECRET}`, title: '' }],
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

  /** The card on a fresh document, and a phone watching it with its copy drawn and the field in the clear. */
  const watched = async (value: string) => {
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/pw?v=${value}`)}`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete' && (await instance.evaluate(`document.getElementById('pw') && document.getElementById('pw').value`)) === value, 'the card page loads')
    // A plain watcher on the same line: every byte the Mac sends to a viewer.
    const wire: string[] = []
    const watcher = new WebSocket(`ws://${origin.slice('http://'.length)}/api/browser/${CARD}/replica?token=tok`)
    watcher.addEventListener('message', (event) => void wire.push(String(event.data)))
    const phone = await browser.open(PHONE)
    await phone.goto(`${origin}/phone`)
    await phone.evaluate(`replica.start(${JSON.stringify(CARD)}, 'tok')`)
    await phone.until(`(() => { const f = replica.field('#pw'); return replica.phase().kind === 'native' && f && f.value === ${JSON.stringify(value)} })()`, 'the copy is drawn, the field in the clear')
    const phases = (): Promise<Phase[]> => phone.evaluate<Phase[]>('replica.phases()')
    const field = (): Promise<Field> => phone.evaluate<Field>(`replica.field('#pw')`)
    const close = async (): Promise<void> => {
      watcher.close()
      await phone.close()
    }
    return { phone, wire, phases, field, close }
  }

  it('text -> password: the copy goes at once, then comes back native with the field masked; the value never travels again', async () => {
    const card = await watched(SECRET)
    try {
      const firstGen = (await card.phases()).find((p) => p.kind === 'native')?.gen ?? 0
      const wireBefore = card.wire.length
      const toggledAt = Date.now()
      await instance.evaluate(`document.getElementById('pw').type = 'password'`)
      const back = (await until(
        async () => {
          const field = await card.field()
          const last = (await card.phases()).at(-1)
          return last?.kind === 'native' && (last.gen ?? 0) > firstGen && field?.type === 'password' ? { field, last } : null
        },
        'native again with the field masked'
      )) as { field: NonNullable<Field>; last: Phase }
      const phases = await card.phases()
      const down = phases.find((p) => p.kind === 'loading' && p.at >= toggledAt)
      process.stdout.write(
        `replica pending: copy down ${down ? down.at - toggledAt : 'never'} ms after the toggle, native again (gen ${back.last.gen}) ${back.last.at - toggledAt} ms after; phases ${JSON.stringify(phases.map((p) => p.kind + (p.gen ? ` ${p.gen}` : '') + (p.reason ? ` ${p.reason}` : '')))}\n`
      )
      expect(down).toBeDefined()
      expect((down as Phase).at - toggledAt).toBeLessThan(2000)
      expect(phases.some((p) => p.kind === 'picture')).toBe(false)
      expect(back.field.value).toBe('•'.repeat(SECRET.length))
      await sleep(200)
      expect(card.wire.slice(wireBefore).join('\n')).not.toContain(SECRET)
      // The Mac said the first copy was for now (pending), not for good.
      expect(card.wire.slice(wireBefore).some((text) => text.includes('"pending":true'))).toBe(true)
    } finally {
      await card.close()
    }
  }, 60_000)

  it('repeated toggles end native and masked, with a bounded number of fresh snapshots, never the picture', async () => {
    const card = await watched('again-secret-1')
    try {
      const wireBefore = card.wire.length
      for (let n = 0; n < 7; n += 1) {
        await instance.evaluate(`document.getElementById('pw').type = ${JSON.stringify(n % 2 === 0 ? 'password' : 'text')}`)
        await sleep(250)
      }
      const field = await until(
        async () => {
          const f = await card.field()
          return (await card.phases()).at(-1)?.kind === 'native' && f?.type === 'password' && f.value === '•'.repeat('again-secret-1'.length) ? f : null
        },
        'native and masked after the toggles',
        20_000
      )
      const hellos = card.wire.slice(wireBefore).filter((text) => text.startsWith('{"t":"rhello"') && !text.includes('"picture"'))
      process.stdout.write(`replica pending: 7 toggles -> ${hellos.length} fresh gens; field ${JSON.stringify(field)}\n`)
      expect(hellos.length).toBeLessThanOrEqual(4)
      expect((await card.phases()).some((p) => p.kind === 'picture')).toBe(false)
    } finally {
      await card.close()
    }
  }, 60_000)

  it('a navigation racing the checkpoint: the new page is drawn native, never the picture', async () => {
    const card = await watched('race-secret')
    try {
      await instance.evaluate(`(() => { document.getElementById('pw').type = 'password'; location.href = ${JSON.stringify(`${origin}/pw?v=next-page`)}; return true })()`)
      await until(async () => {
        const f = await card.field()
        return (await card.phases()).at(-1)?.kind === 'native' && f?.value === 'next-page'
      }, 'the new page is drawn')
      expect((await card.phases()).some((p) => p.kind === 'picture')).toBe(false)
    } finally {
      await card.close()
    }
  }, 60_000)

  it('a page that genuinely cannot be copied (one change over the wire’s bound) stays the picture', async () => {
    const card = await watched('unsupported')
    try {
      await instance.evaluate(`(() => { document.getElementById('big').textContent = 'x'.repeat(300000); return true })()`)
      await until(async () => (await card.phases()).at(-1)?.kind === 'picture', 'the picture')
      await sleep(1500)
      const phases = await card.phases()
      expect(phases.at(-1)).toMatchObject({ kind: 'picture', reason: 'page' })
      expect(card.wire.some((text) => text.includes('"picture":true') && !text.includes('"pending"'))).toBe(true)
    } finally {
      await card.close()
    }
  }, 60_000)
})
