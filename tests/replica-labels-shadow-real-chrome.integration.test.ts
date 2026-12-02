// CARD FIELDS KNOWN ONLY BY THEIR LABEL, AND CLOSED SHADOW ROOTS, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02: a card field whose only clue is its <label> (for=, wrapping,
// aria-labelledby) leaked, and a field inside a CLOSED shadow root, which no page
// script and no recorder can look into, echoed the card into the light DOM. Labels
// are now read live before anything is handed over. Closed shadow roots are found
// by the Mac through CDP (which can see them): one there at load and the recorder
// never starts for the document; one added later and the document is sealed. A
// page that adds a closed root and echoes from it IN THE SAME TASK races the seal:
// what the phone gets is still nothing, and the test reports what the main process
// saw. No case may hang, and the next page is drawn as usual.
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
  '/label': page('<label for="n">Card number</label><input id="n"><label>Expiry <input id="e"></label>', 'Label'),
  '/plain': page('<label for="q">Search</label><input id="q"><div id="host"></div>', 'Plain'),
  '/closed': page(
    `<div id="host"><template shadowrootmode="closed"><input id="inner" placeholder="x"></template></div>
<script>document.getElementById('echo').textContent = 'saved card 4000 0566 5566 5556'</script>`,
    'Closed'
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

describe.skipIf(!enabled)('label-only card fields and closed shadow roots, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-labels-'))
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
    const events = (at = from): string[] => payloads.slice(at).filter((p) => p.startsWith('{"k":"ev"'))
    return { wire, said, native, events, mine: () => payloads.slice(from), close: () => socket.close() }
  }
  const run = (script: string): Promise<unknown> => instance.evaluate(`(() => { ${script}; return true })()`)

  it('a card field known only by its label (for=, wrapping): picture from load, nothing of it handed over', async () => {
    const card = await watched('/label', 'Label')
    await run(`document.getElementById('n').value = '4242424242424242'; document.getElementById('e').value = '12/30'; document.getElementById('echo').textContent = 'Card 4242 4242 4242 4242 exp 12/30'`)
    await sleep(500)
    expect(card.events()).toEqual([])
    expect(found([...card.mine(), ...card.wire], '4242')).toEqual([])
    expect(card.native()).toBe(false)
    card.close()
    await sleep(300)
  }, 60_000)

  it('aria-labelledby added with its value and echo in one turn, and a label renamed to "Card number" in the same turn as the value', async () => {
    const one = await watched('/plain', 'Plain')
    await until(() => one.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const span = document.createElement('span'); span.id = 'lbl'; span.textContent = 'Security code'; document.body.appendChild(span);
      const i = document.createElement('input'); i.setAttribute('aria-labelledby', 'lbl'); i.value = '737'; document.body.appendChild(i);
      document.getElementById('echo').textContent = 'code 737'`)
    await sleep(500)
    expect(one.events(at)).toEqual([])
    expect(found([...one.mine(), ...one.wire], '737')).toEqual([])
    one.close()
    await sleep(300)

    const two = await watched('/plain', 'Plain')
    await until(() => two.native(), 'the plain page is drawn again')
    const from = payloads.length
    await run(`document.querySelector('label[for=q]').textContent = 'Card number'; document.getElementById('q').value = '4000056655665556'; document.getElementById('echo').textContent = 'card 4000 0566 5566 5556'`)
    await sleep(500)
    expect(two.events(from)).toEqual([])
    expect(found([...two.mine(), ...two.wire], '4000')).toEqual([])
    two.close()
    await sleep(300)
  }, 60_000)

  it('a closed shadow root there at load (made by the parser): the recorder never starts for the document; the next page is drawn', async () => {
    const card = await watched('/closed', 'Closed')
    await sleep(1200)
    expect(card.events()).toEqual([])
    expect(found([...card.mine(), ...card.wire], '4000')).toEqual([])
    expect(card.native()).toBe(false)
    card.close()
    await sleep(300)
    const next = await watched('/plain', 'Plain')
    await until(() => next.native(), 'the next page is drawn')
    next.close()
    await sleep(300)
  }, 60_000)

  it('a closed shadow root added later: the document is sealed; an echo in a later task never crosses', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`window.__closed = document.getElementById('host').attachShadow({ mode: 'closed' }); window.__closed.innerHTML = '<input value="6011000990139424">'`)
    await sleep(400)
    await run(`document.getElementById('echo').textContent = 'saved 6011 0009 9013 9424'`)
    await sleep(500)
    expect(found([...card.mine(), ...card.wire], '6011')).toEqual([])
    expect(card.said.filter((m) => m.t === 'rhello').at(-1)).toMatchObject({ picture: true })
    expect(card.events(at).every((p) => !p.includes('6011'))).toBe(true)
    card.close()
    await sleep(300)
  }, 60_000)

  it('a closed shadow root added AND echoed in the same task: the phone gets nothing; what reached the main process is reported', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const r = document.getElementById('host').attachShadow({ mode: 'closed' }); r.innerHTML = '<input value="3566002020360505">'; document.getElementById('echo').textContent = 'saved 3566 0020 2036 0505'`)
    await sleep(800)
    const main = found(payloads.slice(at), '3566')
    process.stdout.write(`replica closed same-task race: ${main.length === 0 ? 'nothing' : 'THE ECHO'} reached the main process; phone got ${found(card.wire, '3566').length === 0 ? 'nothing' : 'THE ECHO'}\n`)
    expect(found(card.wire, '3566')).toEqual([])
    // The verify gate (recorder-script.ts): the held batch was dropped before it could cross.
    expect(main).toEqual([])
    expect(card.said.filter((m) => m.t === 'rhello').at(-1)).toMatchObject({ picture: true })
    card.close()
  }, 60_000)
})
