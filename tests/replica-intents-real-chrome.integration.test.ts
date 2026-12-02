// A PHONE'S INTENTS DONE TO A REAL CARD CHROME (main/replica/replica-intents.ts).
//
// Opt-in (COOKREW_REAL_CHROME_TEST=1). The card is a HeadlessInstance at a
// phone's layout viewport; the intents go up the real /replica WebSocket
// (replica-route.ts) the way a phone sends them, by the rrweb node ids of the
// snapshot that phone was sent. Every assertion reads the PAGE'S OWN state:
// what its own listeners saw, with each event's isTrusted.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { joinSnapshot, type ReplicaDown, type ReplicaIntent, type ReplicaSnapshot } from '../src/shared/replica-wire'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const PHONE = { width: 390, height: 844, mobile: true }
const CARD = 'card-1'

/**
 * Controls, each with a listener that records what reached it. `#trusted` is
 * the Aliyun swas-select pattern: it opens on a trusted mousedown only. `#ctl`
 * keeps a React-style value tracker: an own `value` accessor recording every
 * script write, and an input listener that ignores a value equal to the last
 * write (so a plain `el.value = x` would never reach its state).
 */
const CONTROLS = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Controls</title>
<style>body{margin:0;font:16px sans-serif}#far{margin-top:3000px;display:block}#off{position:fixed;left:-500px;top:10px;width:100px;height:40px}#trusted{width:140px;height:40px;background:#ddd}</style>
<button id="count" type="button">0</button>
<div id="trusted">closed</div>
<input id="name" value="mira">
<input id="ctl" value="">
<input id="pw" type="password" value="hunter22">
<textarea id="note"></textarea>
<div id="rich" contenteditable="true">old</div>
<select id="region"><option value="us">US</option><option value="hk">HK</option></select>
<input id="day" type="date">
<input id="locked" readonly value="fixed">
<form id="form"><input id="q" name="q"></form>
<div id="doomed">doomed</div>
<div id="off">off</div>
<button id="far" type="button">far</button>
<script>
window.log = []
const $ = (id) => document.getElementById(id)
$('count').addEventListener('click', (e) => { $('count').textContent = String(Number($('count').textContent) + 1); log.push('click:' + e.isTrusted) })
$('trusted').addEventListener('mousedown', (e) => { if (e.isTrusted) $('trusted').textContent = 'open' })
$('name').addEventListener('input', (e) => log.push('name:' + e.isTrusted + ':' + e.inputType + ':' + e.data))
const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
let tracked = ''
window.ctlState = ''
Object.defineProperty($('ctl'), 'value', { configurable: true, get() { return native.get.call(this) }, set(v) { tracked = String(v); native.set.call(this, v) } })
$('ctl').addEventListener('input', () => { const now = native.get.call($('ctl')); if (now === tracked) return; tracked = now; window.ctlState = now })
document.addEventListener('keydown', (e) => log.push('keydown:' + e.key + ':' + e.isTrusted))
$('region').addEventListener('change', (e) => log.push('change:' + e.target.value))
$('form').addEventListener('submit', (e) => { e.preventDefault(); log.push('submit:' + $('q').value) })
$('far').addEventListener('click', (e) => log.push('far:' + e.isTrusted))
$('off').addEventListener('click', (e) => log.push('off:' + e.isTrusted))
</script>`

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

interface SnapNode {
  readonly id?: number
  readonly attributes?: Record<string, unknown>
  readonly childNodes?: readonly SnapNode[]
}

/** Each element's rrweb id by its DOM id, read from the snapshot the phone was sent. */
function idsOf(snapshot: string): Map<string, number> {
  const events = JSON.parse(snapshot) as { type: number; data: { node?: SnapNode } }[]
  const ids = new Map<string, number>()
  const walk = (node: SnapNode): void => {
    const domId = node.attributes?.id
    if (typeof domId === 'string' && typeof node.id === 'number') ids.set(domId, node.id)
    for (const child of node.childNodes ?? []) walk(child)
  }
  const full = events.find((event) => event.type === 2)?.data.node
  if (full) walk(full)
  return ids
}

describe.skipIf(!enabled)('a phone’s intents in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-intents-'))
  let server: http.Server
  let port = 0
  let instance: HeadlessInstance
  let route: ReplicaRoute

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      if (request.url !== '/controls') return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(CONTROLS)
    })
    route = createReplicaRoute({ getInstance: async () => instance, enabled: () => true, paired: (token) => token === 'tok', replicaOn: () => true, hub: { lingerMs: 0 } })
    server.on('upgrade', dispatchUpgrade(route, (_request, socket) => socket.destroy()))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: PHONE.width,
      height: PHONE.height,
      tabs: [{ id: 'tab-a', url: `http://127.0.0.1:${port}/controls`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    instance.registerViewportViewer('test')
    instance.claimViewport('test', { ...PHONE, scale: 2 })
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  /** The controls page fresh, a phone on its replica, and that phone's snapshot ids. */
  async function phoneOnControls() {
    await instance.navigate(`http://127.0.0.1:${port}/controls`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the page loads')
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/browser/${CARD}/replica?token=tok`)
    const said: ReplicaDown[] = []
    socket.addEventListener('message', (event) => said.push(JSON.parse(String(event.data)) as ReplicaDown))
    const closed = new Promise<void>((resolve) => socket.addEventListener('close', () => resolve()))
    const snapshotFor = (gen: number): string | null => joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === gen), gen)
    const latest = (): number => Math.max(0, ...said.filter((m) => m.t === 'rhello').map((m) => m.gen))
    // The newest gen, once it has settled: attaching after a fresh navigation may first be shown the copy of the
    // page before (the recorder of the new one says hello a little later: its first events wait for the Mac's
    // check, closed-root-guard.ts). A phone draws the newer gen when it comes; the ids below must be that gen's.
    let gen = 0
    let stableSince = 0
    await until(() => {
      const now = latest()
      if (now === 0 || snapshotFor(now) === null) return false
      if (now !== gen) {
        gen = now
        stableSince = Date.now()
        return false
      }
      // The newest gen for a whole second: a recorder going in for the page just navigated to says hello a
      // little later under load (its first events wait for the Mac's check), and its gen is the one to use.
      return Date.now() - stableSince >= 1000
    }, 'the snapshot arrives and settles', 20_000)
    const ids = idsOf(snapshotFor(gen) as string)
    let aid = 0
    const send = (kind: ReplicaIntent['kind'], domId: string | 0, value?: string, atGen = gen): void => {
      aid += 1
      const id = domId === 0 ? 0 : ids.get(domId)
      if (id === undefined) throw new Error(`no recorded id for #${domId}`)
      socket.send(JSON.stringify({ t: 'rintent', gen: atGen, aid, kind, id, ...(value === undefined ? {} : { value }) }))
    }
    const page = <T>(expression: string): Promise<T> => instance.evaluate(expression) as Promise<T>
    const close = async (): Promise<void> => {
      socket.close()
      await closed
    }
    return { send, page, close, gen, ids }
  }

  it('a tap is a trusted press: the button counts it, and the control that opens on a trusted mousedown only opens', async () => {
    const { send, page, close } = await phoneOnControls()
    try {
      send('tap', 'count')
      await until(async () => (await page<string>(`document.getElementById('count').textContent`)) === '1', 'the button counted the tap')
      expect(await page('log')).toContain('click:true')
      send('tap', 'trusted')
      await until(async () => (await page<string>(`document.getElementById('trusted').textContent`)) === 'open', 'the trusted-only control opened')
    } finally {
      await close()
    }
  }, 60_000)

  it('a control far below the screen is brought into view and pressed for real; one the viewport can never show is clicked through the page', async () => {
    const { send, page, close } = await phoneOnControls()
    try {
      send('tap', 'far')
      await until(async () => (await page<string[]>('log')).includes('far:true'), 'the far button got a trusted click')
      expect(await page<number>('scrollY')).toBeGreaterThan(2000)
      send('tap', 'off')
      await until(async () => (await page<string[]>('log')).includes('off:false'), 'the off-screen control got the DOM click')
    } finally {
      await close()
    }
  }, 60_000)

  it('typing is trusted text of only what changed; a deletion is a trusted Backspace; a React-style tracked field takes it', async () => {
    const { send, page, close } = await phoneOnControls()
    try {
      send('input', 'name', 'miran')
      await until(async () => (await page(`document.getElementById('name').value`)) === 'miran', 'the letter was typed')
      send('input', 'name', 'mian')
      await until(async () => (await page(`document.getElementById('name').value`)) === 'mian', 'the letter was deleted')
      expect(await page<string[]>('log.filter((l) => l.startsWith("name:"))')).toEqual(['name:true:insertText:n', 'name:true:deleteContentBackward:null'])
      send('input', 'ctl', 'hello')
      await until(async () => (await page('ctlState')) === 'hello', 'the tracked field’s own state took the typing')
      send('input', 'note', 'line one')
      send('input', 'rich', 'new text')
      send('input', 'day', '2026-11-30')
      await until(async () => (await page(`document.getElementById('day').value`)) === '2026-11-30', 'the date was set')
      expect(await page(`document.getElementById('note').value`)).toBe('line one')
      expect(await page(`document.getElementById('rich').innerText.trim()`)).toBe('new text')
    } finally {
      await close()
    }
  }, 60_000)

  it('a secret field is edited through its mask: one letter typed on the phone appends one letter to the real password', async () => {
    const { send, page, close } = await phoneOnControls()
    try {
      send('input', 'pw', `${'•'.repeat(8)}!`)
      await until(async () => (await page(`document.getElementById('pw').value`)) === 'hunter22!', 'the letter was appended to the real value')
      send('input', 'pw', 'fresh')
      await until(async () => (await page(`document.getElementById('pw').value`)) === 'fresh', 'a whole new password replaced it')
    } finally {
      await close()
    }
  }, 60_000)

  it('a key is a trusted key: Enter submits the form; a read-only field is not typed in', async () => {
    const { send, page, close } = await phoneOnControls()
    try {
      send('input', 'q', 'search')
      send('key', 'q', 'Enter')
      await until(async () => (await page<string[]>('log')).includes('submit:search'), 'Enter submitted the form')
      expect(await page('log')).toContain('keydown:Enter:true')
      send('input', 'locked', 'changed')
      send('tap', 'count')
      await until(async () => (await page(`document.getElementById('count').textContent`)) === '1', 'the next intent ran')
      expect(await page(`document.getElementById('locked').value`)).toBe('fixed')
    } finally {
      await close()
    }
  }, 60_000)

  it('select picks the option, and the page’s change listener hears it', async () => {
    const { send, page, close } = await phoneOnControls()
    try {
      send('select', 'region', 'hk')
      await until(async () => (await page(`document.getElementById('region').value`)) === 'hk', 'the option was chosen')
      expect(await page('log')).toContain('change:hk')
    } finally {
      await close()
    }
  }, 60_000)

  it('nothing is done for an old gen, for a node that is gone, or while an agent holds the card', async () => {
    const { send, page, close, gen } = await phoneOnControls()
    try {
      send('tap', 'count', undefined, gen - 1)
      await instance.evaluate(`document.getElementById('doomed').remove()`)
      send('tap', 'doomed')
      const release = await instance.beginAgentViewportActivity()
      try {
        expect(instance.viewportState.agentHeld).toBe(true)
        send('tap', 'count')
        await sleep(400)
      } finally {
        release()
      }
      expect(await page(`document.getElementById('count').textContent`)).toBe('0')
      expect(await page('log')).toEqual([])
      // The card stays the agent's for a grace period after it lets go (browser-viewport.ts).
      await until(() => !instance.viewportState.agentHeld, 'the agent’s hold on the card ends')
      send('tap', 'count')
      await until(async () => (await page(`document.getElementById('count').textContent`)) === '1', 'a tap after the agent let go lands')
    } finally {
      await close()
    }
  }, 60_000)
})
