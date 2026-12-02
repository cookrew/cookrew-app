// CLOSED SHADOW ROOTS NESTED INSIDE INSERTED SUBTREES, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02 (blocker): a closed shadow root nested inside a wrapper that
// is inserted in one piece is not in CDP's shallow DOM.childNodeInserted, and a
// root attached under a node CDP was never shown is not pushed either: the card
// and CVC it echoed reached the main process and the phone. Now NO recorder
// event leaves the page before the Mac has looked at the whole document through
// CDP, shadow roots of every depth included (the verify gate): a closed root
// there means the held events are dropped and the document is picture-only. So
// the same-task echo too never crosses. Cases: nested at load, nested in an
// inserted subtree with the echo in the same task and in a later one, deeper
// still, a closed root attached to a node already there, and the way back to a
// page with one (back/forward, where the browser keeps or rebuilds it).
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
const PAGES: Record<string, string> = {
  '/plain': page('<div id="slot"></div><p>ordinary</p>', 'Plain'),
  '/nested': page(
    `<section><div><article><div id="host"><template shadowrootmode="closed"><input value="371449635398431"></template></div></article></div></section>
<script>document.getElementById('echo').textContent = 'saved card 3714 496353 98431'</script>`,
    'Nested'
  )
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

describe.skipIf(!enabled)('closed shadow roots nested in inserted subtrees, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-nested-'))
  let server: http.Server
  let origin = ''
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
    return { wire, said, native, mine: () => payloads.slice(from), close: () => socket.close() }
  }
  const run = (script: string): Promise<unknown> => instance.evaluate(`(() => { ${script}; return true })()`)
  /** A wrapper three levels deep, its innermost element hosting a closed root with a card field. */
  const nestedInsert = (card: string, echo: boolean): string => `
    const wrap = document.createElement('div'); wrap.innerHTML = '<section><div><span class="h"></span></div></section>';
    const r = wrap.querySelector('.h').attachShadow({ mode: 'closed' }); r.innerHTML = '<input value="${card}">';
    document.getElementById('slot').appendChild(wrap);
    ${echo ? `document.getElementById('echo').textContent = 'card ${card.replace(/(\d{4})/g, '$1 ')}'` : ''}`

  it('nested deep inside the page at load (declarative): nothing of the document crosses', async () => {
    const card = await watched('/nested', 'Nested')
    await sleep(1000)
    expect(card.mine().filter((p) => p.startsWith('{"k":"ev"'))).toEqual([])
    expect(found([...card.mine(), ...card.wire], '3714')).toEqual([])
    expect(card.native()).toBe(false)
    card.close()
    await sleep(300)
  }, 60_000)

  it('nested in a subtree inserted in one piece, echoed in the SAME task: neither the main process nor the phone gets it', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(nestedInsert('4000000000003220', true))
    await sleep(800)
    expect(found(payloads.slice(at), '4000')).toEqual([])
    expect(found(card.wire, '4000')).toEqual([])
    expect(payloads.slice(at).filter((p) => p.startsWith('{"k":"ev"'))).toEqual([])
    card.close()
    await sleep(300)
  }, 60_000)

  it('nested in an inserted subtree, echoed in a LATER task; and a closed root attached to a node already there', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(nestedInsert('5200828282828210', false))
    await sleep(300)
    await run(`document.getElementById('echo').textContent = 'card 5200 8282 8282 8210'`)
    await sleep(600)
    expect(found([...payloads.slice(at), ...card.wire], '5200')).toEqual([])
    card.close()
    await sleep(300)

    const again = await watched('/plain', 'Plain')
    await until(() => again.native(), 'the plain page is drawn again')
    const from = payloads.length
    await run(`const r = document.querySelector('p').attachShadow({ mode: 'closed' }); r.innerHTML = '<input value="6011111111111117">'; document.getElementById('echo').textContent = 'card 6011 1111 1111 1117'`)
    await sleep(800)
    expect(found([...payloads.slice(from), ...again.wire], '6011')).toEqual([])
    again.close()
    await sleep(300)
  }, 60_000)

  it('back to a page with a closed root (back/forward), and an ordinary page after: no card ever, the ordinary page drawn', async () => {
    const card = await watched('/nested', 'Nested')
    await sleep(600)
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/plain`)}`)
    await until(async () => (await instance.evaluate('document.title')) === 'Plain', 'the plain page loads')
    await instance.evaluate('history.back()')
    await until(async () => (await instance.evaluate('document.title')) === 'Nested', 'back to the nested page')
    await sleep(1000)
    expect(found([...card.mine(), ...card.wire], '3714')).toEqual([])
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/plain`)}`)
    await until(() => card.native() && card.said.filter((m) => m.t === 'rhello').at(-1)?.title === 'Plain', 'the plain page is drawn after')
    card.close()
  }, 60_000)
})
