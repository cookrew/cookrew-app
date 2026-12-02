// A PAGE WITH A PAYMENT FIELD IS THE PICTURE, DECIDED BEFORE ANYTHING CROSSES, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02 (security blocker): a card number echoed formatted ("4242 4242
// 4242 4242") and a 3-digit CVC went to the main process and the phone; scrubbing
// by value cannot catch a reformatted echo or a short code. So a document with a
// payment field is picture-only, and that is decided in the page before a single
// snapshot or change of it is handed over: at load, when a field is added, when a
// field turns into one (in the same turn as its value and its echo), when it is
// added and taken away in one batch, and inside a shadow root. After that nothing
// of the document is sent, for this recorder and any later one. A password whose
// history would forget a value no longer covered fails closed the same way.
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

const page = (body: string, title: string): string => `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}<p id="echo">-</p><p id="after">-</p>`
const PAGES: Record<string, string> = {
  '/checkout': page('<label>Card <input id="cc" autocomplete="cc-number" inputmode="numeric"></label><label>CVC <input id="cvc" autocomplete="cc-csc"></label>', 'Checkout'),
  '/plain': page('<form id="f"><label>Search <input id="q" name="q" type="text"></label></form>', 'Plain'),
  '/hinted': page('<label>Card <input id="cardnumber" name="cardnumber"></label><label>Security code <input name="cvv"></label>', 'Hinted'),
  '/pw': page('<label>Password <input id="pw" name="pw" type="password"></label>', 'Password')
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

/** Every string value in a JSON text, inner JSON texts opened too. */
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

describe.skipIf(!enabled)('a page with a payment field, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-payment-'))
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

  /** The card on a fresh document, a viewer watching it. */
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
    // Its hello: titled for an ordinary page, untitled for a sealed one (nothing of the page), and then the picture.
    await until(() => said.some((m) => m.t === 'rhello' && (m.title === title || m.picture === true)), `${title} is said`)
    const mine = (): string[] => payloads.slice(from)
    /** The recorder's events (k:'ev') handed to the main process since `at`. */
    const eventsSince = (at: number): string[] => payloads.slice(at).filter((p) => p.startsWith('{"k":"ev"'))
    const native = (): boolean => {
      const last = said.filter((m) => m.t === 'rhello').at(-1)
      return last?.t === 'rhello' && last.picture !== true && said.some((m) => m.t === 'rsnap' && m.gen === last.gen)
    }
    return { wire, said, mine, eventsSince, native, close: () => socket.close() }
  }
  const run = (script: string): Promise<unknown> => instance.evaluate(`(() => { ${script}; return true })()`)

  it('a checkout page (cc-number, cc-csc) is the picture from load: no event of it is handed over, typed and echoed formatted', async () => {
    const card = await watched('/checkout', 'Checkout')
    await run(`const cc = document.getElementById('cc'); cc.value = '4242424242424242'; cc.dispatchEvent(new Event('input', { bubbles: true }));
      const cvc = document.getElementById('cvc'); cvc.value = '737'; cvc.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('echo').textContent = 'Card 4242 4242 4242 4242, CVC 737'`)
    await sleep(600)
    expect(card.mine().filter((p) => p.startsWith('{"k":"ev"'))).toEqual([])
    // The recorder's over names its document now (recorder-script.ts · sayOver): it may arrive before the hello.
    expect(card.mine().some((p) => p.startsWith('{"k":"over"'))).toBe(true)
    expect(card.native()).toBe(false)
    for (const secret of ['4242', '737']) expect(found([...card.mine(), ...card.wire], secret), secret).toEqual([])
    card.close()
    await sleep(300)
  }, 60_000)

  it('a page without one, then a card field added with its value and a formatted echo in the same turn: nothing of it crosses, and nothing after', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const f = document.getElementById('f'); const i = document.createElement('input'); i.setAttribute('autocomplete', 'cc-number'); i.value = '4111111111111111'; f.appendChild(i);
      document.getElementById('echo').textContent = 'Paying with 4111 1111 1111 1111'`)
    await sleep(300)
    await run(`document.getElementById('after').textContent = 'after-detection-text'`)
    await sleep(500)
    expect(card.eventsSince(at)).toEqual([])
    for (const secret of ['4111', 'after-detection-text']) expect(found([...card.mine(), ...card.wire], secret), secret).toEqual([])
    expect(card.said.filter((m) => m.t === 'rhello').at(-1)).toMatchObject({ picture: true })
    card.close()
    await sleep(300)
  }, 60_000)

  it('an ordinary field turned into a CVC (autocomplete, value and echo in one turn), and a field added and removed in one batch', async () => {
    const card = await watched('/plain', 'Plain')
    await until(() => card.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const q = document.getElementById('q'); q.setAttribute('autocomplete', 'cc-csc'); q.value = '919'; document.getElementById('echo').textContent = 'CVC: 919'`)
    await sleep(500)
    expect(card.eventsSince(at)).toEqual([])
    expect(found([...card.mine(), ...card.wire], '919')).toEqual([])
    card.close()
    await sleep(300)

    const again = await watched('/plain', 'Plain')
    await until(() => again.native(), 'the plain page is drawn again')
    const from = payloads.length
    await run(`const i = document.createElement('input'); i.setAttribute('autocomplete', 'cc-number'); i.value = '5555555555554444'; document.body.appendChild(i);
      document.getElementById('echo').textContent = 'card 5555 5555 5555 4444'; i.remove()`)
    await sleep(500)
    expect(again.eventsSince(from)).toEqual([])
    expect(found([...again.mine(), ...again.wire], '5555')).toEqual([])
    again.close()
    await sleep(300)
  }, 60_000)

  it('a card field with no autocomplete but named like one, and one inside a shadow root', async () => {
    const hinted = await watched('/hinted', 'Hinted')
    await run(`document.getElementById('cardnumber').value = '378282246310005'; document.getElementById('echo').textContent = 'Amex 3782 822463 10005'`)
    await sleep(500)
    expect(hinted.mine().filter((p) => p.startsWith('{"k":"ev"'))).toEqual([])
    expect(found([...hinted.mine(), ...hinted.wire], '3782')).toEqual([])
    hinted.close()
    await sleep(300)

    const shadow = await watched('/plain', 'Plain')
    await until(() => shadow.native(), 'the plain page is drawn')
    const at = payloads.length
    await run(`const host = document.createElement('div'); document.body.appendChild(host); const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<input autocomplete="cc-number" value="6011111111111117"><span>6011 1111 1111 1117</span>'`)
    await sleep(500)
    expect(shadow.eventsSince(at)).toEqual([])
    expect(found([...shadow.mine(), ...shadow.wire], '6011')).toEqual([])
    shadow.close()
    await sleep(300)
  }, 60_000)

  it('a password edited past what its history keeps (values that are not prefixes of the last): fails closed, no value crosses', async () => {
    const card = await watched('/pw', 'Password')
    await until(() => card.native(), 'the password page is drawn')
    const values = Array.from({ length: 24 }, (_, n) => `Pw${n}-${(n * 104729).toString(36)}-zz`)
    for (const value of values) {
      await run(`const p = document.getElementById('pw'); p.value = ${JSON.stringify(value)}; p.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('echo').textContent = 'echo ' + p.value`)
      await sleep(20)
    }
    await run(`document.getElementById('echo').textContent = 'old: ' + ${JSON.stringify(values[0])}`)
    await sleep(500)
    for (const value of values) expect(found([...card.mine(), ...card.wire], value.slice(0, 8)), value).toEqual([])
    expect(card.said.filter((m) => m.t === 'rhello').at(-1)).toMatchObject({ picture: true })
    card.close()
  }, 60_000)
})
