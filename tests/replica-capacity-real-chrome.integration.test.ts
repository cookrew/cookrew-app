// MANY HIDDEN FIELDS, SEVERAL PASSWORDS, VALUES CHANGING ALL THE TIME, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Review 2026-12-02 (blocker): the page's list of secret values held the newest
// 32 of ANY sensitive field, hidden ones included, so 31 hidden values pushed a
// password out and its echo went to the Mac and the phone in the clear; and a
// hidden "false" would have blanked the word everywhere. Here: 40 hidden fields
// (one "false"), two passwords typed a letter at a time and echoed as they are
// typed (and a few letters behind), 40 more hidden fields added and changed
// while it goes on, one password revealed. No string the recorder hands the main
// process (over CDP) and no byte a viewer gets holds a password or a hidden
// value; the page's own word "false" still shows. A page with more secret fields
// than the page can keep apart is the picture, with nothing of them sent.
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
const ALPHA = 'Alpha-Sentinel-111x'
const BRAVO = 'Bravo-Sentinel-222y'
const hidden = (n: number): string => `hid${String(n).padStart(2, '0')}-${(n * 7919).toString(36)}`

const MANY = `<!doctype html><meta charset="utf-8"><title>Many</title>
<form id="f">${Array.from({ length: 40 }, (_, n) => `<input type="hidden" name="h${n}" value="${hidden(n)}">`).join('')}
<input type="hidden" name="remember" value="false">
<label>One <input id="p1" name="p1" type="password" value=""></label>
<label>Two <input id="p2" type="password" value=""></label></form>
<p id="plain">Remember me: false</p><p id="echo">-</p><p id="lag">-</p>`

const FLOOD = `<!doctype html><meta charset="utf-8"><title>Flood</title>
${Array.from({ length: 40 }, (_, n) => `<input type="password" name="pw${n}" value="flood-secret-${n}-zz">`).join('')}<p>flood</p>`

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

/** Every string value in a JSON text, inner JSON texts opened too. Numbers are not strings. */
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

describe.skipIf(!enabled)('many hidden fields, several passwords, changing values, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-capacity-'))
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
      const html = (body: string) => void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
      if (request.url === '/many') return html(MANY)
      if (request.url === '/flood') return html(FLOOD)
      response.writeHead(404).end()
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({ executablePath: chrome as string, profileDir: path.join(root, 'profile'), width: 390, height: 844, tabs: [{ id: 'tab-a', url: `${origin}/many`, title: '' }], activeTabId: 'tab-a' })
    await instance.start()
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the page loads')
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const viewer = () => {
    const wire: string[] = []
    const said: ReplicaDown[] = []
    const socket = new WebSocket(`ws://${origin.slice('http://'.length)}/api/browser/${CARD}/replica?token=tok`)
    socket.addEventListener('message', (event) => {
      wire.push(String(event.data))
      said.push(JSON.parse(String(event.data)) as ReplicaDown)
    })
    return { wire, said, close: () => socket.close() }
  }

  /** Type `value` into `selector` a letter at a time; after each, the echo shows both passwords now, and the lag line shows one 3 letters behind. */
  const typeSlowly = async (selector: string, value: string): Promise<void> => {
    for (let n = 1; n <= value.length; n += 1) {
      await instance.evaluate(`(() => {
        const f = document.querySelector(${JSON.stringify(selector)}); f.value = ${JSON.stringify(value.slice(0, n))}; f.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('echo').textContent = 'now: ' + document.getElementById('p1').value + ' / ' + document.getElementById('p2').value;
        document.getElementById('lag').textContent = 'lag: ' + ${JSON.stringify(value.slice(0, Math.max(0, n - 3)))};
        return true })()`)
      await sleep(15)
    }
  }

  it('no password and no hidden value in any CDP payload or any byte sent, while the page’s own "false" still shows', async () => {
    const watch = viewer()
    await until(() => watch.said.some((m) => m.t === 'rsnap'), 'the copy is drawn')
    await typeSlowly('#p1', ALPHA)
    // 40 more hidden fields, added and changed while the second password is typed.
    await instance.evaluate(`(() => { const f = document.getElementById('f'); for (let n = 40; n < 80; n += 1) { const h = document.createElement('input'); h.type = 'hidden'; h.name = 'h' + n; h.value = ${JSON.stringify('hid')} + n + '-' + (n * 7919).toString(36); f.appendChild(h) } return true })()`)
    await typeSlowly('#p2', BRAVO)
    await instance.evaluate(`(() => { document.querySelectorAll('input[type=hidden]').forEach((h, n) => { h.value = h.value + '-v2'; h.setAttribute('value', h.value) }); return true })()`)
    // Reveal the first and keep typing in it.
    await instance.evaluate(`document.getElementById('p1').type = 'text'`)
    await typeSlowly('#p1', `${ALPHA}-more`)
    await sleep(500)

    const everything = [...payloads, ...watch.wire]
    process.stdout.write(`replica capacity: ${payloads.length} CDP payloads, ${watch.wire.length} messages sent\n`)
    for (const secret of ['Alpha-Sent', 'Bravo-Sent', 'Sentinel-111', 'Sentinel-222', 'hid00-', 'hid39-', 'hid79-']) {
      expect(found(everything, secret), secret).toEqual([])
    }
    // The page's own text "false" is not a secret because a hidden field holds "false".
    expect(found(everything, 'Remember me: false').length).toBeGreaterThan(0)
    watch.close()
    await sleep(300)
  }, 120_000)

  it('more secret fields than the page can keep apart: the picture, with nothing of them sent', async () => {
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/flood`)}`)
    await until(async () => (await instance.evaluate('document.title')) === 'Flood', 'the flood page loads')
    const from = payloads.length
    const watch = viewer()
    // A sealed document says hello with no title (nothing of the page), and is the picture.
    await until(() => watch.said.some((m) => m.t === 'rhello' && m.picture === true), 'the flood page is said, as the picture')
    await sleep(800)
    const last = watch.said.filter((m) => m.t === 'rhello').at(-1)
    expect(last).toMatchObject({ title: '', picture: true })
    expect(watch.said.some((m) => m.t === 'rsnap' && last?.t === 'rhello' && m.gen === last.gen)).toBe(false)
    expect(found([...payloads.slice(from), ...watch.wire], 'flood-secret-')).toEqual([])
    watch.close()
  }, 60_000)
})
