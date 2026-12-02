// CHILD FRAMES DECIDED BY ORIGIN, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02 (blocker): a same-origin iframe added after the recorder began,
// a closed shadow root made inside it, and the card echoed from it into the parent
// reached the phone. Now the rule is deterministic and needs no look inside a frame:
// a top document with ANY same-origin child frame — at start or attached later — is
// picture-only for that document; a cross-origin frame cannot reach the page's DOM
// and stays tile-backed (the copy is drawn). about:blank, srcdoc, an empty or
// unparsable origin, and a frame whose origin cannot be compared count as
// same-origin (fail closed). The cross-origin origin here is the same server under
// `localhost` (the page's is `127.0.0.1`): a different host, so a different origin.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { startReplicaTap } from '../src/main/replica/replica-tap'
import type { ReplicaDown } from '../src/shared/replica-wire'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-1'

const page = (body: string, title: string): string => `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}<p id="echo">-</p>`
const PAGES = (other: string): Record<string, string> => ({
  '/plain': page('<div id="slot"></div><p>ordinary</p>', 'Plain'),
  '/same': page('<iframe id="inner" src="/inner" width="200" height="80"></iframe><p>parent</p>', 'Same'),
  '/crossed': page(`<iframe id="inner" src="${other}/inner" width="200" height="80"></iframe><p>parent</p>`, 'Crossed'),
  '/nested': page(`<iframe id="outer" src="/outer?other=${encodeURIComponent(other)}" width="200" height="80"></iframe>`, 'Nested'),
  '/outer': page(`<script>document.write('<iframe src="' + new URLSearchParams(location.search).get('other') + '/inner"></iframe>')</script>`, 'Outer'),
  '/inner': page('<p>inner-marker</p>', 'Inner'),
  '/inner-card': page(
    `<script>const host = document.createElement('div'); document.body.appendChild(host);
      const r = host.attachShadow({ mode: 'closed' }); r.innerHTML = '<input value="4111111111111111">';
      parent.document.getElementById('echo').textContent = 'card 4111 1111 1111 1111, cvc 737';</script>`,
    'InnerCard'
  )
})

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

describe.skipIf(!enabled)('child frames decided by origin, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-frame-'))
  let server: http.Server
  let origin = ''
  let other = ''
  let instance: HeadlessInstance
  let route: ReplicaRoute
  const payloads: string[] = []

  beforeAll(async () => {
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: { lingerMs: 0, startTap: (cdp, onPayload) => startReplicaTap(cdp, (payload) => (payloads.push(payload), onPayload(payload))) }
    })
    server = http.createServer((request, response) => {
      const body = pages[new URL(request.url ?? '/', 'http://x').pathname]
      if (body === undefined) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
    })
    let pages: Record<string, string> = {}
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    other = origin.replace('127.0.0.1', 'localhost')
    pages = PAGES(other)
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
    await until(async () => (await instance.evaluate('document.title')) === title && (await instance.evaluate('document.readyState')) === 'complete', `${pathname} loads`)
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
    const picture = (): boolean => said.filter((m) => m.t === 'rhello').at(-1)?.t === 'rhello' && said.filter((m) => m.t === 'rhello').at(-1)?.picture === true
    return { wire, said, native, picture, mine: () => payloads.slice(from), close: () => socket.close() }
  }
  const run = (script: string): Promise<unknown> => instance.evaluate(`(() => { ${script}; return true })()`)

  it('(a) an ordinary CROSS-ORIGIN iframe there at load: the copy is drawn (tile-backed), never sealed', async () => {
    const card = await watched('/crossed', 'Crossed')
    await until(() => card.native(), 'the crossed page is drawn')
    await run(`document.getElementById('echo').textContent = 'ordinary'`)
    await sleep(500)
    expect(card.said.some((m) => m.t === 'rhello' && m.picture === true)).toBe(false)
    expect(found(card.wire, 'ordinary').length).toBeGreaterThan(0)
    card.close()
    await sleep(300)
  }, 60_000)

  it('(b) a same-origin iframe there at load: the document is the picture, no copy ever sent', async () => {
    const card = await watched('/same', 'Same')
    await until(() => card.picture(), 'the same-origin framed page is the picture')
    await sleep(600)
    // After the picture hello of this document, nothing of it is sent: no snapshot, no change.
    const pictureAt = card.said.findLastIndex((m) => m.t === 'rhello' && m.picture === true)
    expect(card.said.slice(pictureAt).filter((m) => m.t === 'rsnap' || m.t === 'rmut')).toEqual([])
    expect(found(card.wire, 'inner-marker')).toEqual([])
    card.close()
    await sleep(300)
  }, 60_000)

  it('(c) a same-origin iframe added after start with a closed root echoing into the parent: sealed before any payload', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const f = document.createElement('iframe'); f.src = '/inner-card'; document.getElementById('slot').appendChild(f)`)
    await sleep(1500)
    expect(payloads.slice(at).filter((p) => p.startsWith('{"k":"ev"'))).toEqual([])
    expect(found(payloads.slice(at), '4111')).toEqual([])
    expect(found(payloads.slice(at), '737')).toEqual([])
    expect(found(card.wire, '4111')).toEqual([])
    expect(card.picture()).toBe(true)
    card.close()
    await sleep(300)
  }, 60_000)

  it('(d) srcdoc and about:blank frames added after start: sealed (their origin cannot be compared)', async () => {
    for (const make of [
      `const f = document.createElement('iframe'); f.srcdoc = '<p>srcdoc</p>'; document.getElementById('slot').appendChild(f)`,
      `const f = document.createElement('iframe'); f.src = 'about:blank'; document.getElementById('slot').appendChild(f)`
    ]) {
      const card = await watched('/plain', 'Plain')
      await until(() => card.native(), 'the plain page is drawn')
      await run(make)
      await sleep(800)
      expect(card.picture()).toBe(true)
      card.close()
      await sleep(300)
    }
  }, 60_000)

  it('(f) a same-origin iframe attached, a closed root inside it echoing into the parent, and the iframe detached in the SAME task: sealed, nothing crosses', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const f = document.createElement('iframe'); f.src = '/inner-card'; document.getElementById('slot').appendChild(f);
      setTimeout(() => f.remove(), 0)`)
    await sleep(1500)
    expect(found(payloads.slice(at), '4111')).toEqual([])
    expect(found(payloads.slice(at), '737')).toEqual([])
    expect(found(card.wire, '4111')).toEqual([])
    expect(card.picture()).toBe(true)
    card.close()
    await sleep(300)
  }, 60_000)

  it('(g) a CROSS-ORIGIN iframe added after start: within the grace it is proven, and the copy stays native (tile-backed)', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    await run(`const f = document.createElement('iframe'); f.src = ${JSON.stringify(`${other}/inner`)}; document.getElementById('slot').appendChild(f)`)
    await sleep(800)
    await run(`document.getElementById('echo').textContent = 'still native'`)
    await sleep(600)
    // This document's last hello is the one on screen (an earlier document's replay may hold a sealed hello).
    expect(card.native()).toBe(true)
    expect(found(card.wire, 'still native').length).toBeGreaterThan(0)
    card.close()
  }, 60_000)

  it('(h) an about:blank editor iframe (no src) added after start: sealed', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const f = document.createElement('iframe'); document.getElementById('slot').appendChild(f);
      f.contentDocument.body.innerHTML = '<div contenteditable="true">note</div>';
      document.getElementById('echo').textContent = 'blank editor'`)
    await sleep(1000)
    expect(found(payloads.slice(at), 'blank editor')).toEqual([])
    expect(card.picture()).toBe(true)
    card.close()
    await sleep(300)
  }, 60_000)

  it('(i) a srcdoc iframe added after start: sealed', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    await run(`const f = document.createElement('iframe'); f.srcdoc = '<p>srcdoc</p>'; document.getElementById('slot').appendChild(f)`)
    await sleep(800)
    expect(card.picture()).toBe(true)
    card.close()
    await sleep(300)
  }, 60_000)

  it('(j) a sandboxed iframe without allow-same-origin: sealed, even to a different origin', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    await run(`const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.src = ${JSON.stringify(`${other}/inner`)}; document.getElementById('slot').appendChild(f)`)
    await sleep(800)
    expect(card.picture()).toBe(true)
    card.close()
    await sleep(300)
  }, 60_000)

  it('(k) data: and blob: iframes added after start: sealed', async () => {
    for (const src of ["data:text/html,<p>x</p>", "blob:about:blank"]) {
      const card = await watched('/plain', 'Plain')
      await until(() => card.native(), 'the plain page is drawn')
      await run(`const f = document.createElement('iframe'); f.src = ${JSON.stringify(src)}; document.getElementById('slot').appendChild(f)`)
      await sleep(800)
      expect(card.picture(), src).toBe(true)
      card.close()
      await sleep(300)
    }
  }, 90_000)

  it('(l) an iframe put in cross-origin, its src then changed to this origin: sealed when it changes', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    await run(`const f = document.createElement('iframe'); f.src = ${JSON.stringify(`${other}/inner`)}; document.getElementById('slot').appendChild(f)`)
    await sleep(500)
    await run(`document.getElementById('slot').firstElementChild.src = '/inner-card'`)
    await sleep(900)
    expect(card.picture()).toBe(true)
    card.close()
  }, 60_000)

  it('(e) a cross-origin frame NESTED inside a same-origin one: the same-origin child seals the document', async () => {
    const card = await watched('/nested', 'Nested')
    await until(() => card.picture(), 'the nested page is the picture')
    await sleep(600)
    const pictureAt = card.said.findLastIndex((m) => m.t === 'rhello' && m.picture === true)
    expect(card.said.slice(pictureAt).filter((m) => m.t === 'rsnap' || m.t === 'rmut')).toEqual([])
    card.close()
  }, 60_000)
})
