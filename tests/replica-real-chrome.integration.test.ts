// A REAL CARD CHROME RECORDED, A REAL SECOND CHROME REPLAYING IT (main/replica/*).
//
// Opt-in (COOKREW_REAL_CHROME_TEST=1). The card is a HeadlessInstance at a phone's
// layout viewport (390x844); its replica is read over the real /replica WebSocket
// (replica-route.ts) the way a phone dials it; a second Chrome rebuilds it with
// the vendored rrweb Replayer in live mode, as the spike's phone.js did.
//
// The page: the design report (tests/fixtures/replica/report.html, or
// COOKREW_REPLICA_PAGE). Proven here: the replica's DOM digest equals the
// source's after a change made since the snapshot; a phone scroll moves the card,
// clamped to the page; a new top document is the next gen; secrets leave masked;
// rrweb is invisible to the page's own world; with the switch off nothing goes
// into the page at all.
import http from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CdpClient } from '../src/main/cdp-client'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { REPLICA_BINDING } from '../src/main/replica/recorder-script'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { RRWEB_SOURCE } from '../src/main/replica/rrweb.vendor'
import { joinSnapshot, type ReplicaDown, type ReplicaMutations, type ReplicaSnapshot } from '../src/shared/replica-wire'
import { launchBrowser, type Browser, type Tab } from './support/chrome-driver'

const chrome = findChrome()
const REPORT = process.env.COOKREW_REPLICA_PAGE ?? path.join(__dirname, 'fixtures', 'replica', 'report.html')
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null && existsSync(REPORT)
const PHONE = { width: 390, height: 844, mobile: true }
const CARD = 'card-1'

const FORM = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title>
<form><input id="who" value="mira"><input id="pw" type="password" value="hunter22"><input type="hidden" name="csrf" value="csrf-token-9f2">
<input id="otp" autocomplete="one-time-code" value="482913"><button type="button">Sign in</button></form>`

/**
 * The phone: rrweb's Replayer in live mode, fed batches of recorded events, with
 * the live settings the console's replica uses (renderer replica-surface.ts):
 * no paused animations, no virtual DOM, and a baseline later than any event, so
 * a phone that joins after the page was recorded applies every change at once
 * (rrweb's defaults applied them to a virtual DOM nobody flushed: found here).
 */
const PHONE_PAGE = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}#root iframe{border:0;display:block}.replayer-mouse,.replayer-mouse-tail{display:none!important}</style>
<div id="root"></div><script>${RRWEB_SOURCE}</script><script>
let replayer = null
window.__feed = (json) => {
  const events = JSON.parse(json)
  if (!replayer) {
    replayer = new rrweb.Replayer([], { root: document.getElementById('root'), liveMode: true, mouseTail: false, showWarning: false, showDebug: false, triggerFocus: false, pauseAnimation: false, useVirtualDom: false, skipInactive: false, UNSAFE_replayCanvas: false })
    replayer.startLive(Number.MAX_SAFE_INTEGER)
  }
  for (const e of events) replayer.addEvent(e)
  return events.length
}
window.__replicaDoc = () => replayer && replayer.iframe && replayer.iframe.contentDocument
</script>`

/** One string both sides compute: element names with their classes, and the visible text, in document order. */
const DIGEST = `((root) => {
  const SKIP = new Set(['script', 'noscript', 'style', 'link', 'meta', 'template', 'title', 'head'])
  const out = []
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.textContent.replace(/\\s+/g, ' ').trim()
        if (text) out.push('#' + text)
      } else if (child.nodeType === 1 && !SKIP.has(child.localName)) {
        const cls = (child.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).sort().join('.')
        out.push('<' + child.localName + (cls ? '.' + cls : ''))
        walk(child)
        out.push('>')
      }
    }
  }
  if (root) walk(root)
  return out.join('\\n')
})`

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

/** A phone on the replica socket: everything it was sent, in order. */
function dial(port: number): { socket: WebSocket; said: ReplicaDown[]; closed: Promise<void> } {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/browser/${CARD}/replica?token=tok`)
  const said: ReplicaDown[] = []
  socket.addEventListener('message', (event) => said.push(JSON.parse(String(event.data)) as ReplicaDown))
  const closed = new Promise<void>((resolve) => {
    socket.addEventListener('close', () => resolve())
    socket.addEventListener('error', () => resolve())
  })
  return { socket, said, closed }
}

const latestGen = (said: readonly ReplicaDown[]): number => Math.max(0, ...said.filter((m) => m.t === 'rhello').map((m) => m.gen))
const snapshotOf = (said: readonly ReplicaDown[], gen: number): string | null =>
  joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === gen), gen)
const changesOf = (said: readonly ReplicaDown[], gen: number): ReplicaMutations[] =>
  said.filter((m): m is ReplicaMutations => m.t === 'rmut' && m.gen === gen).sort((a, b) => a.seq - b.seq)

describe.skipIf(!enabled)('a page replica in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-real-'))
  let server: http.Server
  let port = 0
  let origin = ''
  let instance: HeadlessInstance
  let browser: Browser
  let phone: Tab
  let replicaOn = true
  let route: ReplicaRoute

  beforeAll(async () => {
    const report = readFileSync(REPORT, 'utf8')
    server = http.createServer((request, response) => {
      const page = request.url === '/form' ? FORM : request.url === '/phone' ? PHONE_PAGE : request.url === '/report' ? report : null
      if (page === null) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page)
    })
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => replicaOn,
      hub: { lingerMs: 0 }
    })
    server.on('upgrade', dispatchUpgrade(route, (_request, socket) => socket.destroy()))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    origin = `http://127.0.0.1:${port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: PHONE.width,
      height: PHONE.height,
      tabs: [{ id: 'tab-a', url: `${origin}/report`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    instance.registerViewportViewer('test')
    instance.claimViewport('test', { ...PHONE, scale: 2 })
    browser = await launchBrowser()
    phone = await browser.open(PHONE)
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await browser?.close()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const openReport = async (): Promise<void> => {
    await instance.navigate(`${origin}/report`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the report loads')
  }

  it('with the switch off, the socket is refused and nothing goes into the page', async () => {
    replicaOn = false
    const send = vi.spyOn(CdpClient.prototype, 'send')
    try {
      await openReport()
      const { closed, said } = dial(port)
      await closed
      expect(said).toEqual([])
      const replicaCalls = send.mock.calls.filter(
        ([method, params]) => method === 'Page.createIsolatedWorld' || (method === 'Runtime.addBinding' && (params as { name?: string })?.name === REPLICA_BINDING)
      )
      expect(replicaCalls).toEqual([])
    } finally {
      send.mockRestore()
      replicaOn = true
    }
  }, 60_000)

  it('the replica of the report rebuilds to the same DOM, changes after the snapshot included, and a phone scroll moves the card within the page', async () => {
    await openReport()
    const { socket, said, closed } = dial(port)
    try {
      const gen = await until(() => (snapshotOf(said, latestGen(said)) ? latestGen(said) : 0), 'a snapshot arrives')
      const hello = said.find((m) => m.t === 'rhello' && m.gen === gen)
      expect(hello).toMatchObject({ vw: PHONE.width, vh: PHONE.height })
      expect(await instance.evaluate('typeof window.rrweb + typeof window.' + REPLICA_BINDING)).toBe('undefinedundefined')

      await instance.evaluate(`document.body.insertAdjacentHTML('beforeend', '<p class="added late">added after the snapshot</p>')`)
      await until(() => changesOf(said, gen).some((m) => m.ops.includes('added after the snapshot')), 'the change arrives')

      await phone.goto(`${origin}/phone`)
      const snapshot = snapshotOf(said, gen) as string
      await phone.evaluate(`__feed(${JSON.stringify(snapshot)})`)
      for (const change of changesOf(said, gen)) await phone.evaluate(`__feed(${JSON.stringify(change.ops)})`)
      await phone.until(`(() => { const d = __replicaDoc(); return d && d.body && d.body.textContent.includes('added after the snapshot') })()`, 'the replica shows the change')

      const source = (await instance.evaluate(`${DIGEST}(document.body)`)) as string
      const replica = await phone.evaluate<string>(`${DIGEST}(__replicaDoc().body)`)
      expect(source.split('\n').length).toBeGreaterThan(500)
      expect(replica).toBe(source)

      const max = (await instance.evaluate('document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight')) as number
      expect(max).toBeGreaterThan(PHONE.height)
      socket.send(JSON.stringify({ t: 'rscroll', gen, id: 0, x: 0, y: 9_000_000 }))
      await until(async () => Math.abs(((await instance.evaluate('scrollY')) as number) - max) <= 1, 'the card scrolls to its end, no further')
      await sleep(REPLICA_SCROLL_GAP)
      socket.send(JSON.stringify({ t: 'rscroll', gen, id: 0, x: 0, y: -400 }))
      await until(async () => (await instance.evaluate('scrollY')) === 0, 'the card scrolls back to the top, no further')
      socket.send(JSON.stringify({ t: 'rscroll', gen: gen - 1, id: 0, x: 0, y: 800 }))
      await sleep(300)
      expect(await instance.evaluate('scrollY')).toBe(0)
    } finally {
      socket.close()
      await closed
    }
  }, 90_000)

  it('a new top document is the next gen, and its secrets leave masked, typed ones too', async () => {
    await openReport()
    const { socket, said, closed } = dial(port)
    try {
      const first = await until(() => (snapshotOf(said, latestGen(said)) ? latestGen(said) : 0), 'the report snapshot arrives')
      await instance.navigate(`${origin}/form`)
      const gen = await until(() => (latestGen(said) > first && snapshotOf(said, latestGen(said)) ? latestGen(said) : 0), 'the form is the next gen')
      expect(said.find((m) => m.t === 'rhello' && m.gen === gen)).toMatchObject({ title: 'Sign in', vw: PHONE.width })
      const snapshot = snapshotOf(said, gen) as string
      expect(snapshot).toContain('mira')
      expect(snapshot).not.toContain('hunter22')
      expect(snapshot).not.toContain('csrf-token-9f2')
      expect(snapshot).not.toContain('482913')

      await instance.evaluate(`document.getElementById('pw').focus()`)
      await instance.dispatchInput('Input.insertText', { text: 'typed-s3cret' })
      await instance.evaluate(`document.getElementById('pw').blur()`)
      await until(() => changesOf(said, gen).some((m) => m.ops.includes('"source":5')), 'the typing is recorded')
      expect(await instance.evaluate(`document.getElementById('pw').value`)).toContain('typed-s3cret')
      expect(JSON.stringify(said)).not.toContain('typed-s3cret')
      expect(JSON.stringify(said)).not.toContain('hunter22')
    } finally {
      socket.close()
      await closed
    }
  }, 90_000)
})

/** The route applies a phone's scrolls at most every 50 ms (replica-viewer.ts · REPLICA_SCROLL_MS); one gap more. */
const REPLICA_SCROLL_GAP = 120
