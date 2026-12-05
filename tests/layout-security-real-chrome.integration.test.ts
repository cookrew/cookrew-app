// NO SECRET REACHES THE PHONE ON THE LAYOUT STREAM, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// A real card Chrome (HeadlessInstance), the real layout route, and a plain watcher socket that keeps
// every byte the Mac sends (tests/support/layout-watcher.ts). Each adversarial case of the page replica's audit is
// replayed against DOMSnapshot's data: a typed sentinel must be in no message, ever.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createLayoutRoute, dispatchUpgrade, type LayoutRoute } from '../src/main/layout/layout-route'
import { LayoutWatcher } from './support/layout-watcher'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-1'
const SENTINEL = 'Zq9-SENTINEL-pw-41'

const HEAD = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
const PAGES: Record<string, string> = {
  reveal: `${HEAD}<label>Password <input id="pw" name="pw" type="password"></label><p id="echo">-</p>`,
  hidden: `${HEAD}<form><input type="hidden" name="csrf" value="${SENTINEL}"><p>visible words</p></form>`,
  plain: `${HEAD}<h1>Checkout</h1><p>Your order</p>`,
  label: `${HEAD}<label for="f1">Card number</label><input id="f1"><p>Pay</p>`,
  closed: `${HEAD}<div id="host"></div><script>
    const root = document.getElementById('host').attachShadow({ mode: 'closed' });
    root.innerHTML = '<input id="cp" type="password"><span id="say">-</span><div id="inner"></div>';
    const inner = root.getElementById('inner').attachShadow({ mode: 'closed' });
    inner.innerHTML = '<p id="deep">deep</p>';
    window.__root = root; window.__inner = inner;
  </script>`,
  frame: `${HEAD}<h1>Frames</h1>`,
  child: `${HEAD}<input id="fp" type="password"><p>CHILDTEXT</p>`,
  turned: `${HEAD}<div id="spot"></div><p id="echo">-</p>`,
  // A bank PIN: a plain text field masked by CSS alone.
  pin: `${HEAD}<label>PIN <input id="pin" type="tel" style="-webkit-text-security: disc"></label><p id="pecho">-</p>`,
  // Every shape an echo leaks in: text-transform, ::after attr(), spaces, two spans, script toUpperCase.
  shapes: `${HEAD}<style>#up{text-transform:uppercase}#aft::after{content:attr(data-echo)}</style>
    <input id="pw" type="password"><div id="up">-</div><p id="aft" data-echo="-"></p>
    <p id="spaced">-</p><p><span id="left">-</span><span id="right">-</span></p><p id="nosplit">-</p>`,
  // Text hidden on screen by a blur is pixels, never text.
  blurred: `${HEAD}<input id="pw" type="password"><div id="blur" style="filter: blur(6px)">-</div>`,
  // A card named only in Chinese.
  labelZh: `${HEAD}<label for="f1">银行卡号</label><input id="f1"><p>支付</p>`,
  // Big strings no node draws: a 1 MB hydration payload and 120 KB of critical CSS must not cost the page its layout.
  payload: `${HEAD}<script>window.__data = "${'hydrationPayload'.repeat(64_000)}";</script>
    <style>body{margin:0}${'.p{margin:0;padding:0}'.repeat(6000)}</style>
    <input id="pw" type="password"><p id="echo">-</p><p>page words</p>`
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

describe.skipIf(!enabled)('the layout stream keeps secrets on the Mac, in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-layout-security-'))
  let server: http.Server
  let origin = ''
  let instance: HeadlessInstance
  let route: LayoutRoute
  const logged: string[] = []

  beforeAll(async () => {
    route = createLayoutRoute({ getInstance: async () => instance, enabled: () => true, paired: (token) => token === 'tok', layoutOn: () => true })
    server = http.createServer((request, response) => {
      const name = (request.url ?? '').replace(/^\/page\//, '').split('?')[0]
      const body = PAGES[name]
      if (!body) return void response.writeHead(404).end()
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `${origin}/page/plain`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
    }
  }, 60_000)

  afterAll(async () => {
    vi.restoreAllMocks()
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
    expect(logged.join('\n')).not.toContain(SENTINEL)
  })

  const open = async (name: string): Promise<LayoutWatcher> => {
    await instance.navigate(`${origin}/page/${name}`)
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', `${name} loads`)
    const watcher = new LayoutWatcher(origin, CARD)
    await until(() => watcher.list !== null || watcher.picture() !== null, `${name}: the first list`)
    return watcher
  }
  const typeInto = async (focus: string, text: string): Promise<void> => {
    await instance.evaluate(`(${focus}).focus()`)
    await instance.replicaTarget()!.send('Input.insertText', { text })
  }

  it('show password: typed while a password, revealed, typed on, echoed — the sentinel is in no message', async () => {
    const w = await open('reveal')
    await typeInto(`document.getElementById('pw')`, SENTINEL)
    await until(() => w.texts().includes('•'.repeat(SENTINEL.length)), 'the bullets are drawn')
    await instance.evaluate(`document.getElementById('pw').type = 'text'`)
    await typeInto(`document.getElementById('pw')`, 'X')
    await instance.evaluate(`document.getElementById('echo').textContent = 'you typed ' + document.getElementById('pw').value`)
    await until(() => w.texts().some((t) => t.startsWith('you typed')), 'the echo is drawn')
    await sleep(300)
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).not.toContain(SENTINEL.slice(0, 5))
    expect(w.texts()).toContain('•'.repeat(SENTINEL.length + 1))
    w.close()
  })

  it('a field turned from password to text in one task (never captured as a password) stays masked', async () => {
    const w = await open('turned')
    await instance.evaluate(`(() => {
      const f = document.createElement('input'); f.type = 'password'; f.id = 'late';
      document.getElementById('spot').append(f);
      f.value = ${JSON.stringify(SENTINEL)};
      f.type = 'text';
      document.getElementById('echo').textContent = 'echo ' + f.value;
    })()`)
    await until(() => w.texts().some((t) => t.startsWith('echo')), 'the change is drawn')
    await sleep(300)
    expect(w.all()).not.toContain(SENTINEL)
    w.close()
  })

  it('a hidden input value, added and evicted, is never sent (not even its length)', async () => {
    const w = await open('hidden')
    await instance.evaluate(`(() => { const h = document.querySelector('input[type=hidden]'); h.remove(); document.forms[0].append(h); h.value = ${JSON.stringify(`${SENTINEL}2`)}; })()`)
    await sleep(500)
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).not.toContain('•'.repeat(SENTINEL.length))
    expect(w.texts()).toContain('visible words')
    w.close()
  })

  it('a card field appearing later turns the stream into the picture, and nothing of it is sent', async () => {
    const w = await open('plain')
    await instance.evaluate(`(() => { const f = document.createElement('input'); f.autocomplete = 'cc-number'; f.value = '4242424242424242'; document.body.append(f); })()`)
    await until(() => w.picture() === 'payment', 'the picture, for payment')
    await until(() => w.closed, 'the socket closes')
    expect(w.all()).not.toContain('4242424242424242')
  })

  it('a card field flashed in and out between two captures still seals the document', async () => {
    const w = await open('plain')
    await instance.evaluate(`(() => { const f = document.createElement('input'); f.name = 'cardnumber'; document.body.append(f); f.remove(); })()`)
    await until(() => w.picture() === 'payment', 'the picture, for a flash')
  })

  it('a field named a card only by its <label> is the picture from the start', async () => {
    const w = await open('label')
    expect(w.picture()).toBe('payment')
    expect(w.list).toBeNull()
  })

  it('a password and its echo inside nested closed shadow roots are masked; a flashed closed root leaves nothing', async () => {
    const w = await open('closed')
    await typeInto(`window.__root.getElementById('cp')`, SENTINEL)
    await instance.evaluate(`window.__root.getElementById('say').textContent = 'said ' + window.__root.getElementById('cp').value`)
    await instance.evaluate(`window.__inner.getElementById('deep').textContent = 'deep ' + window.__root.getElementById('cp').value`)
    await until(() => w.texts().some((t) => t.startsWith('deep')), 'the nested root is drawn')
    // A closed root attached, echoed into and removed in one task: no capture can see it.
    await instance.evaluate(`(() => { const d = document.createElement('div'); document.body.append(d); const r = d.attachShadow({ mode: 'closed' }); r.innerHTML = '<p>' + ${JSON.stringify(`flash ${SENTINEL}`)} + '</p>'; d.remove(); })()`)
    await sleep(400)
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.texts().some((t) => t.startsWith('said ') && t.includes('•'))).toBe(true)
    w.close()
  })

  it('a same-origin frame added then removed: an ROI while there, never its text, and its secrets feed the echo search', async () => {
    const w = await open('frame')
    await instance.evaluate(`(() => { const f = document.createElement('iframe'); f.id = 'f'; f.src = '/page/child'; document.body.append(f); })()`)
    await until(async () => (await instance.evaluate(`!!document.getElementById('f').contentDocument && document.getElementById('f').contentDocument.readyState === 'complete' && !!document.getElementById('f').contentDocument.getElementById('fp')`)) === true, 'the frame loads')
    await instance.evaluate(`document.getElementById('f').contentDocument.getElementById('fp').focus()`)
    await instance.replicaTarget()!.send('Input.insertText', { text: SENTINEL })
    await instance.evaluate(`(() => { const p = document.createElement('p'); p.id = 'e'; p.textContent = 'top echo ' + document.getElementById('f').contentDocument.getElementById('fp').value; document.body.append(p); })()`)
    await until(() => w.texts().some((t) => t.startsWith('top echo')), 'the echo is drawn')
    expect(w.list!.e.some((e) => e.o.some((op) => op[0] === 9 && op[5] === 'iframe'))).toBe(true)
    await instance.evaluate(`document.getElementById('f').remove()`)
    await until(() => !w.list!.e.some((e) => e.o.some((op) => op[0] === 9)), 'the frame is gone')
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).not.toContain('CHILDTEXT')
    w.close()
  })

  it('what DOMSnapshot returns: closed roots inside the top document, same-origin/srcdoc/blank frames as documents, out-of-process frames not at all', async () => {
    const port = (server.address() as AddressInfo).port
    PAGES.facts = `${HEAD}<div id="c"></div>
      <iframe src="/page/child"></iframe><iframe srcdoc="<p>SRCDOC</p>"></iframe><iframe id="b"></iframe>
      <iframe sandbox src="/page/child"></iframe><iframe src="http://localhost:${port}/page/child"></iframe>
      <script>document.getElementById('c').attachShadow({ mode: 'closed' }).innerHTML = '<input value="CLOSEDVALUE"><span>CLOSEDTEXT</span>';
      document.getElementById('b').contentDocument.body.innerHTML = '<p>BLANKTEXT</p>';</script>`
    await instance.navigate(`${origin}/page/facts`)
    await until(async () => (await instance.evaluate(`[...document.querySelectorAll('iframe')].every((f) => { try { return !f.contentDocument || f.contentDocument.readyState === 'complete' } catch { return true } })`)) === true, 'frames load')
    await sleep(500)
    const { readSnapshot } = await import('../src/main/layout/layout-snapshot')
    const snap = readSnapshot(await instance.replicaTarget()!.send('DOMSnapshot.captureSnapshot', { computedStyles: ['display'] }))
    expect(snap).not.toBeNull()
    const textsOf = (d: number): string[] => snap!.documents[d].layout.text.filter((i) => i >= 0).map((i) => snap!.strings[i])
    // The top document holds the closed root's text and its field's value.
    expect(textsOf(0)).toContain('CLOSEDTEXT')
    const top = snap!.documents[0].nodes
    expect((top.inputValue?.value ?? []).map((i) => snap!.strings[i])).toContain('CLOSEDVALUE')
    expect((top.shadowRootType?.value ?? []).map((i) => snap!.strings[i])).toContain('closed')
    // Same-origin, srcdoc and about:blank are documents of their own; the sandboxed and cross-site frames are absent.
    expect(snap!.documents).toHaveLength(4)
    const all = snap!.documents.flatMap((_, d) => textsOf(d))
    expect(all).toContain('SRCDOC')
    expect(all).toContain('BLANKTEXT')
    expect(all.filter((t) => t === 'CHILDTEXT')).toHaveLength(1)
  })

  it('a PIN masked only by CSS is bullets, and stays masked when the CSS mask is removed and more is typed', async () => {
    const w = await open('pin')
    await typeInto(`document.getElementById('pin')`, SENTINEL)
    await until(() => w.texts().includes('•'.repeat(SENTINEL.length)), 'the PIN is bullets')
    await instance.evaluate(`document.getElementById('pecho').textContent = 'pin ' + document.getElementById('pin').value.toUpperCase()`)
    await until(() => w.texts().some((t) => t.startsWith('pin ')), 'the echo is drawn')
    // The mask is taken off and more is typed into what is now a plain field.
    await instance.evaluate(`document.getElementById('pin').style.webkitTextSecurity = 'none'`)
    await typeInto(`document.getElementById('pin')`, 'X')
    await sleep(500)
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).not.toContain(SENTINEL.toUpperCase())
    expect(w.all()).not.toContain(SENTINEL.slice(0, 5))
    w.close()
  })

  it('shaped echoes (uppercase, ::after attr(), spaces, split spans, toUpperCase) never carry the password', async () => {
    const w = await open('shapes')
    await typeInto(`document.getElementById('pw')`, SENTINEL)
    await instance.evaluate(`(() => {
      const v = document.getElementById('pw').value
      document.getElementById('up').textContent = 'up ' + v
      document.getElementById('aft').setAttribute('data-echo', 'after ' + v)
      document.getElementById('spaced').textContent = 'spaced ' + v.split('').join(' ')
      document.getElementById('left').textContent = v.slice(0, 7)
      document.getElementById('right').textContent = v.slice(7)
      document.getElementById('nosplit').textContent = 'script ' + v.toUpperCase()
    })()`)
    await until(() => w.texts().some((t) => t.startsWith('spaced ')), 'the shaped echoes are drawn')
    await sleep(500)
    const said = w.all()
    expect(said).not.toContain(SENTINEL)
    expect(said).not.toContain(SENTINEL.toUpperCase())
    expect(said).not.toContain(SENTINEL.slice(0, 7))
    expect(said).not.toContain(SENTINEL.split('').join(' '))
    w.close()
  })

  it('a 1 MB inline script and a 120 KB inline style do not seal the page, and a typed password stays absent', async () => {
    const w = await open('payload')
    expect(w.picture()).toBeNull()
    expect(w.list).not.toBeNull()
    await typeInto(`document.getElementById('pw')`, SENTINEL)
    await instance.evaluate(`document.getElementById('echo').textContent = 'typed ' + document.getElementById('pw').value.toUpperCase()`)
    await until(() => w.texts().some((t) => t.startsWith('typed ')), 'the echo is drawn')
    expect(w.texts()).toContain('page words')
    expect(w.all()).not.toContain(SENTINEL)
    expect(w.all()).not.toContain(SENTINEL.toUpperCase())
    w.close()
  })

  it('text hidden on screen by a blur is an effect ROI, never its text', async () => {
    const w = await open('blurred')
    await typeInto(`document.getElementById('pw')`, SENTINEL)
    await instance.evaluate(`document.getElementById('blur').textContent = 'secret ' + ${JSON.stringify(SENTINEL)}`)
    await until(() => w.list !== null && w.list.e.some((e) => e.o.some((op) => op[0] === 9 && op[5] === 'effect')), 'the blur is an effect ROI')
    await sleep(400)
    expect(w.all()).not.toContain(SENTINEL)
    w.close()
  })

  it('a card named only in Chinese is the picture', async () => {
    const w = await open('labelZh')
    expect(w.picture()).toBe('payment')
    expect(w.list).toBeNull()
  })

  it('the plain relay line is refused, and the switch off refuses it before anything', async () => {
    const off = createLayoutRoute({ getInstance: async () => instance, enabled: () => true, paired: () => true, layoutOn: () => false })
    expect(off.handles({ url: `/api/browser/${CARD}/layout` })).toBe(true)
    const { layoutLineRefused } = await import('../src/main/layout/layout-line')
    expect(layoutLineRefused(`/api/browser/${CARD}/layout?enc=gzip`, true)).toBe(true)
  })
})
