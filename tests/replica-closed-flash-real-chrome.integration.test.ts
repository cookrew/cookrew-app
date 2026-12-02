// FLASH CLOSED ROOTS, CUSTOM ELEMENTS, BIG AND BUSY PAGES, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02: a closed root attached, echoed from and removed in ONE task
// is gone before any look at the current DOM, so such a look proves nothing; and
// reading the whole document for every batch took 660 ms at 50k nodes, 16 s at
// 200k. Now a batch is released only on what was observed of it: every node CDP
// reports inserted has its subtree inspected, a root attached to a node CDP knows
// is reported as it happens, and every node the page removed in the batch is
// inspected after removal by reference (the recorder's own observer keeps them).
// Anything that cannot be inspected, too many of them, or a check past its
// deadline seals the document. One whole-document read per document, after a
// cheap count that keeps an oversized page out of it.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { startReplicaTap, type ReplicaCdp } from '../src/main/replica/replica-tap'
import type { ReplicaDown } from '../src/shared/replica-wire'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-1'

const page = (body: string, title: string): string => `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}<p id="echo">-</p>`
/** `n` elements made by script (an explicit <body> first: without one the script runs in <head>, before there is a body). */
const big = (n: number): string => page(`<body><script>const f = document.createDocumentFragment(); for (let i = 0; i < ${n}; i += 1) f.appendChild(document.createElement('i')); document.body.appendChild(f)</script>`, 'Big')
const PAGES: Record<string, string> = {
  '/plain': page('<div id="slot"></div><p id="p">ordinary</p><div id="list"></div>', 'Plain'),
  '/big': big(60_000)
}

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

function strings(text: string): string[] {
  const out: string[] = []
  const stack: unknown[] = []
  try {
    stack.push(JSON.parse(text))
  } catch {
    return [text]
  }
  while (stack.length > 0) {
    const one = stack.pop()
    if (typeof one === 'string') {
      out.push(one)
      if (/^[[{]/.test(one)) {
        try {
          stack.push(JSON.parse(one))
        } catch {
          // A plain string.
        }
      }
    } else if (one !== null && typeof one === 'object') for (const inner of Object.values(one)) stack.push(inner)
  }
  return out
}
const found = (texts: readonly string[], needle: string): string[] => texts.flatMap((text) => strings(text).filter((one) => one.includes(needle)))

describe.skipIf(!enabled)('flash closed roots, custom elements, big and busy pages, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-flash-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let route: ReplicaRoute
  const payloads: string[] = []
  /** Every CDP method the tap sent, counted: the whole document must not be read per batch. */
  const sentMethods: string[] = []
  const counted = (cdp: ReplicaCdp): ReplicaCdp => ({
    on: cdp.on.bind(cdp),
    off: cdp.off.bind(cdp),
    send: (method, params) => {
      sentMethods.push(method)
      return cdp.send(method, params)
    }
  })

  beforeAll(async () => {
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: { lingerMs: 0, startTap: (cdp, onPayload) => startReplicaTap(counted(cdp), (payload) => (payloads.push(payload), onPayload(payload))) }
    })
    server = http.createServer((request, response) => {
      const body = PAGES[new URL(request.url ?? '/', 'http://x').pathname]
      if (body === undefined) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({ executablePath: chrome as string, profileDir: path.join(root, 'profile'), width: 390, height: 844, tabs: [{ id: 'tab-a', url: `${origin}/plain`, title: '' }], activeTabId: 'tab-a' })
    await instance.start()
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the page loads')
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const watched = async (pathname: string, title: string) => {
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}${pathname}`)}`)
    await until(async () => (await instance.evaluate('document.title')) === title && (await instance.evaluate('document.readyState')) === 'complete', `${pathname} loads`, 30_000)
    const from = payloads.length
    const wire: string[] = []
    const said: ReplicaDown[] = []
    const socket = new WebSocket(`ws://${origin.slice('http://'.length)}/api/browser/${CARD}/replica?token=tok`)
    socket.addEventListener('message', (event) => {
      wire.push(String(event.data))
      said.push(JSON.parse(String(event.data)) as ReplicaDown)
    })
    const native = (): boolean => {
      const last = said.filter((m) => m.t === 'rhello').at(-1)
      return last?.t === 'rhello' && last.picture !== true && said.some((m) => m.t === 'rsnap' && m.gen === last.gen)
    }
    return { wire, said, native, mine: () => payloads.slice(from), close: () => socket.close() }
  }
  const run = (script: string): Promise<unknown> => instance.evaluate(`(() => { ${script}; return true })()`)
  /** One ordinary page per case, its copy drawn; `script` runs in one task; nothing of `secret` may cross. */
  const flash = async (script: string, secret: string): Promise<void> => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(script)
    await sleep(900)
    expect(found(payloads.slice(at), secret), `main ${secret}`).toEqual([])
    expect(found(card.wire, secret), `phone ${secret}`).toEqual([])
    card.close()
    await sleep(300)
  }

  it('attach to a node already there, echo, remove it, all in one task', async () => {
    await flash(`const p = document.getElementById('p'); const r = p.attachShadow({ mode: 'closed' }); r.innerHTML = '<input value="4917610000000000">';
      document.getElementById('echo').textContent = 'card 4917 6100 0000 0000'; p.remove()`, '4917')
  }, 60_000)

  it('a host created, inserted, given a closed root, echoed from and removed, all in one task', async () => {
    await flash(`const h = document.createElement('span'); document.getElementById('slot').appendChild(h); h.attachShadow({ mode: 'closed' }).innerHTML = '<input value="4035501000000008">';
      document.getElementById('echo').textContent = 'card 4035 5010 0000 0008'; h.remove()`, '4035')
  }, 60_000)

  it('a wrapper inserted, a host deep inside it given a closed root, echoed, and only the host removed', async () => {
    await flash(`const w = document.createElement('section'); w.innerHTML = '<div><div><span class="h"></span></div></div>'; document.getElementById('slot').appendChild(w);
      const h = w.querySelector('.h'); h.attachShadow({ mode: 'closed' }).innerHTML = '<input value="4111111145551142">';
      document.getElementById('echo').textContent = 'card 4111 1111 4555 1142'; h.remove()`, '4111')
  }, 60_000)

  it('a custom element attaching a closed root in its constructor, nested in an inserted wrapper; kept, and in a flash', async () => {
    await flash(`if (!customElements.get('x-card')) customElements.define('x-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<input value="5425233430109903">' } });
      const w = document.createElement('div'); w.innerHTML = '<div><x-card></x-card></div>'; document.getElementById('slot').appendChild(w);
      document.getElementById('echo').textContent = 'card 5425 2334 3010 9903'`, '5425')
    await flash(`if (!customElements.get('y-card')) customElements.define('y-card', class extends HTMLElement { connectedCallback() { if (!this.__r) this.__r = this.attachShadow({ mode: 'closed' }); this.__r.innerHTML = '<input value="2223000048410010">' } });
      const w = document.createElement('div'); w.innerHTML = '<div><y-card></y-card></div>'; document.getElementById('slot').appendChild(w);
      document.getElementById('echo').textContent = 'card 2223 0000 4841 0010'; w.remove()`, '2223')
  }, 60_000)

  it('a page too big to inspect (60 000 nodes) is the picture at once, without a whole-document read, and does not hang', async () => {
    const before = sentMethods.filter((m) => m === 'DOM.getDocument').length
    const started = Date.now()
    const card = await watched('/big', 'Big')
    expect(await instance.evaluate("document.getElementsByTagName('*').length")).toBeGreaterThan(60_000)
    await until(() => card.said.some((m) => m.t === 'rhello' && m.picture === true), 'the big page is the picture', 20_000)
    process.stdout.write(`replica big page: the picture ${Date.now() - started} ms after the load began\n`)
    expect(sentMethods.filter((m) => m === 'DOM.getDocument').length).toBe(before)
    expect(card.native()).toBe(false)
    card.close()
    await sleep(300)
  }, 60_000)

  it('a busy page (inserts every 10 ms for 3 s) stays drawn, its changes arrive, and the document is not read per batch', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const reads = sentMethods.filter((m) => m === 'DOM.getDocument').length
    await run(`let n = 0; window.__busy = setInterval(() => { const li = document.createElement('div'); li.textContent = 'row-' + (n += 1); document.getElementById('list').appendChild(li); if (n >= 300) clearInterval(window.__busy) }, 10)`)
    const started = Date.now()
    await until(() => found(card.wire, 'row-300').length > 0, 'the last row reaches the phone', 20_000)
    const took = Date.now() - started
    process.stdout.write(`replica busy page: 300 inserts in ~3 s reached the phone after ${took} ms; whole-document reads during it: ${sentMethods.filter((m) => m === 'DOM.getDocument').length - reads}\n`)
    expect(card.native()).toBe(true)
    expect(sentMethods.filter((m) => m === 'DOM.getDocument').length - reads).toBe(0)
    expect(took).toBeLessThan(10_000)
    card.close()
  }, 60_000)
})
