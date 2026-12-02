// SECRETS ACROSS RECONNECTS, TABS, RE-RENDERS AND HOSTILE PAGES, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// Security audit 2026-12-02 reproduced plaintext leaks across A -> B -> A and a
// recorder restart (its ids start over), and raw passwords reaching the main
// process. Here a real card Chrome with two tabs, the real recorder, route and
// socket. Every payload the recorder hands the MAIN PROCESS is kept (a hook on
// the tap), and every byte a viewer is sent: after a password is typed, the page
// reveals it, the viewer reconnects (a new hub, a new recorder in the same
// document), the card goes to tab B and back to A, a short PIN is re-rendered as
// a plain text input and echoed, no string anywhere holds a secret. A page whose
// DOM nests 1600 deep cannot take the main process down: the card is the picture
// and the next page is drawn as usual.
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
const SENTINEL = 'Kx7-AUDIT-sentinel-93'
const PIN = '4821'

const SIGN_IN = `<!doctype html><meta charset="utf-8"><title>Sign in</title>
<label>Password <input id="pw" name="pw" type="password" value=""></label>
<span id="pinbox"><input id="pin" type="password" value=""></span>
<p id="echo">-</p>`
const OTHER = '<!doctype html><meta charset="utf-8"><title>Other</title><p>another tab</p>'
/** Nested by script: the HTML parser itself flattens markup past ~512 levels, the DOM API does not. */
const deep = (depth: number): string =>
  `<!doctype html><meta charset="utf-8"><title>Deep</title><body><script>let at = document.body; for (let n = 0; n < ${depth}; n += 1) { const d = document.createElement('div'); at.appendChild(d); at = d } at.textContent = 'bottom'</script>`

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

/** Every string value in a JSON text, inner JSON texts opened too (a snapshot's data, a batch's ops). Numbers are not strings. */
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
          // Not JSON: a plain string, already kept.
        }
      }
    } else if (one !== null && typeof one === 'object') {
      for (const inner of Object.values(one)) stack.push(inner)
    }
  }
  return out
}
const holds = (texts: readonly string[], secret: string): boolean => texts.some((text) => strings(text).some((one) => one.includes(secret)))

describe.skipIf(!enabled)('secrets across reconnects, tabs, re-renders and hostile pages, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-sensitive-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let route: ReplicaRoute
  /** Every payload the recorder handed the main process. */
  const payloads: string[] = []
  const tabs = () => [
    { id: 'tab-a', url: `${origin}/a`, title: '' },
    { id: 'tab-b', url: `${origin}/b`, title: '' }
  ]

  beforeAll(async () => {
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: {
        lingerMs: 0,
        startTap: (cdp, onPayload) =>
          startReplicaTap(cdp, (payload) => {
            payloads.push(payload)
            onPayload(payload)
          })
      }
    })
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://x')
      const html = (body: string) => void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
      if (url.pathname === '/a') return html(SIGN_IN)
      if (url.pathname === '/b') return html(OTHER)
      if (url.pathname === '/deep') return html(deep(Number(url.searchParams.get('n') ?? 1600)))
      response.writeHead(404).end()
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({ executablePath: chrome as string, profileDir: path.join(root, 'profile'), width: 390, height: 844, tabs: tabs(), activeTabId: 'tab-a' })
    await instance.start()
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'tab A loads')
  }, 60_000)

  afterAll(async () => {
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  /** A viewer on the card's replica line: every byte it is sent, and its messages read. */
  const viewer = () => {
    const wire: string[] = []
    const said: ReplicaDown[] = []
    const socket = new WebSocket(`ws://${origin.slice('http://'.length)}/api/browser/${CARD}/replica?token=tok`)
    socket.addEventListener('message', (event) => {
      wire.push(String(event.data))
      said.push(JSON.parse(String(event.data)) as ReplicaDown)
    })
    /** A copy is drawn: the latest gen is not the picture and its snapshot is in. */
    const drawn = () =>
      until(() => {
        const hellos = said.filter((m) => m.t === 'rhello')
        const last = hellos.at(-1)
        return last && last.t === 'rhello' && last.picture !== true && said.some((m) => m.t === 'rsnap' && m.gen === last.gen) ? last.gen : null
      }, 'a copy is drawn')
    return { wire, said, drawn, close: () => socket.close() }
  }

  const type = (selector: string, value: string): Promise<unknown> =>
    instance.evaluate(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)

  it('a revealed password, a viewer reconnecting (a new recorder in the same document), and the card going to tab B and back', async () => {
    const one = viewer()
    await one.drawn()
    const firstHello = (await until(() => payloads.map((p) => JSON.parse(p) as { k?: string; doc?: string; rec?: string }).filter((m) => m.k === 'hello').at(-1) ?? null, 'the recorder says hello')) as { doc?: string; rec?: string }
    const docA = firstHello.doc as string
    const recA = firstHello.rec as string
    await type('#pw', SENTINEL)
    await sleep(200)
    await instance.evaluate(`document.getElementById('pw').type = 'text'`)
    await type('#pw', `${SENTINEL}!`)
    await instance.evaluate(`document.getElementById('echo').textContent = 'You typed ' + document.getElementById('pw').value`)
    await sleep(300)
    one.close()
    // The hub lingers 0 ms: it stops, and the recorder is taken out of the page.
    await sleep(500)

    const two = viewer()
    await two.drawn()
    // The reconnected recorder's hello (same document, new incarnation): its page store was kept.
    const helloTwo = (await until(
      () => payloads.map((p) => JSON.parse(p) as { k?: string; doc?: string; rec?: string; store?: string }).filter((m) => m.k === 'hello' && m.doc === docA && m.rec !== recA).at(-1) ?? null,
      'the reconnected recorder says hello',
      8000
    )) as { store?: string }
    expect(helloTwo.store).toBe('kept')
    await type('#pw', `${SENTINEL}!!`)
    await sleep(300)

    // Tab B, then back to A: the hub follows each, a recorder goes into each, A's comes back to the same document.
    await instance.syncTabs(tabs(), 'tab-b')
    await until(() => two.said.some((m) => m.t === 'rhello' && m.title === 'Other'), 'tab B is shown')
    await instance.syncTabs(tabs(), 'tab-a')
    await until(() => two.said.filter((m) => m.t === 'rhello' && m.title === 'Sign in').length >= 2, 'tab A is shown again')
    await two.drawn()
    await type('#pw', `${SENTINEL}!!!`)
    await sleep(400)

    const recs = new Set(payloads.map((p) => JSON.parse(p) as { k?: string; rec?: string }).filter((m) => m.k === 'hello').map((m) => m.rec))
    process.stdout.write(`replica sensitive: ${payloads.length} payloads to main from ${recs.size} recorder incarnations, ${one.wire.length + two.wire.length} messages to viewers\n`)
    expect(recs.size).toBeGreaterThanOrEqual(3)
    expect(holds(payloads, SENTINEL)).toBe(false)
    expect(holds(one.wire, SENTINEL)).toBe(false)
    expect(holds(two.wire, SENTINEL)).toBe(false)
    two.close()
    await sleep(300)
  }, 90_000)

  it('a short PIN typed as a password, then re-rendered as a plain text input with no name, and echoed', async () => {
    const watch = viewer()
    await watch.drawn()
    const from = payloads.length
    await type('#pin', PIN)
    await sleep(300)
    // The page swaps the field for a new element (a "show PIN" built by re-rendering), and says it.
    await instance.evaluate(
      `(() => { const v = document.getElementById('pin').value; document.getElementById('pinbox').innerHTML = '<input type="text" value="' + v + '">'; document.getElementById('echo').textContent = 'PIN ' + v; return true })()`
    )
    await type('#pinbox input', `${PIN}5`)
    await sleep(400)
    expect(holds(payloads.slice(from), PIN)).toBe(false)
    expect(holds(watch.wire, PIN)).toBe(false)
    watch.close()
    await sleep(300)
  }, 60_000)

  it('a page nested 1600 deep (past the Mac’s bound; Chrome itself hangs at 2000): the main process does not fall over, the card is the picture, the next page is drawn', async () => {
    const watch = viewer()
    await watch.drawn()
    await instance.syncTabs(tabs(), 'tab-b')
    await until(() => watch.said.some((m) => m.t === 'rhello' && m.title === 'Other'), 'tab B is shown')
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/deep?n=1600`)}`)
    // Either the recorder could not make a snapshot of it at all, or the Mac refused it: never a drawn copy.
    await sleep(2500)
    const deepGens = watch.said.filter((m) => m.t === 'rhello' && m.title === 'Deep')
    expect(deepGens.every((m) => m.t !== 'rhello' || m.picture === true || !watch.said.some((s) => s.t === 'rsnap' && s.gen === m.gen))).toBe(true)
    await instance.evaluate(`location.href = ${JSON.stringify(`${origin}/b`)}`)
    await until(() => {
      const last = watch.said.filter((m) => m.t === 'rhello').at(-1)
      return last?.t === 'rhello' && last.title === 'Other' && last.picture !== true && watch.said.some((m) => m.t === 'rsnap' && m.gen === last.gen)
    }, 'the next page is drawn')
    watch.close()
  }, 60_000)
})
