// A PAYMENT SELECT'S CHOICE NEVER LEAVES THE MAC, IN REAL CHROME (COOKREW_REAL_CHROME_TEST=1).
//
// A customizable select (<button><selectedcontent>) makes Chrome copy the chosen
// option's content into <selectedcontent>, and copy it again whenever the choice
// changes. The real recorder, the real route and socket carry the card page's
// replica here; the secret select (`autocomplete="section-2fa one-time-code"`; a PAYMENT select makes the page picture-only, last test)
// must show its list but never its choice, and an ordinary select beside it
// shows its choice as before, which proves the copy really travels.
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'
import { createReplicaRoute, dispatchUpgrade, type ReplicaRoute } from '../src/main/replica/replica-route'
import { startReplicaTap } from '../src/main/replica/replica-tap'
import { REPLICA_NO_CHOICE, type RecorderNode } from '../src/shared/replica-sanitize'
import { joinSnapshot, type ReplicaDown, type ReplicaMutations, type ReplicaSnapshot } from '../src/shared/replica-wire'
import { launchBrowser, type Browser } from './support/chrome-driver'
import { realChoices } from './support/replica-no-choice'

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null
const CARD = 'card-1'

const options = (prefix: string): string =>
  ['01-Jan', '07-Jul', '12-Dec']
    .map((m) => {
      const chosen = m.startsWith('07')
      // The chosen one is marked every way a page does: selected, a camelCase class, a roving tabindex, an inline style.
      const marks = chosen ? ' selected class="opt isSelected" tabindex="0" style="background:rgb(1,2,3)"' : ' class="opt" tabindex="-1"'
      return `<div class="w"><option value="${m.slice(0, 2)}"${marks}><span>${prefix}-${m}</span></option></div>`
    })
    .join('')

const SITE = `<!doctype html><meta charset="utf-8"><title>Pay</title>
<style>.cz, .cz::picker(select) { appearance: base-select }</style>
<select class="cz" id="pay" autocomplete="section-2fa one-time-code" aria-activedescendant="o07"><button data-state="07" aria-label="Expiry 07"><selectedcontent></selectedcontent></button>${options('PAY')}</select>
<select class="cz" id="plain" name="color"><button><selectedcontent></selectedcontent></button>${options('PLAIN')}</select>
<select id="classic" autocomplete="one-time-code"><option value="2029">Y2029</option><option value="2031" selected>Y2031</option></select>
<div id="staging" aria-selected="true"><span class="v">MOVED-<b>Visa</b>-4242</span></div>`

const rawPayloads: string[] = []
const payloadsSeen = (): string[] => rawPayloads
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | Promise<T>, why: string, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out: ${why}`)
    await sleep(50)
  }
}

const find = (node: RecorderNode, test: (one: RecorderNode) => boolean): RecorderNode | null => {
  if (test(node)) return node
  for (const child of node.childNodes ?? []) {
    const hit = find(child, test)
    if (hit) return hit
  }
  return null
}
const texts = (node: RecorderNode | null): string =>
  node === null ? '' : `${node.textContent ?? ''}${(node.childNodes ?? []).map((child) => texts(child)).join('')}`

describe.skipIf(!enabled)('a secret select in real Chrome', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-replica-select-'))
  let server: http.Server
  let port = 0
  let instance: HeadlessInstance
  let route: ReplicaRoute
  let socket: WebSocket
  const said: ReplicaDown[] = []
  let supported = false

  beforeAll(async () => {
    const bundle = (await build({ entryPoints: ['tests/support/replica-resources-fixture.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0].contents
    route = createReplicaRoute({
      getInstance: async () => instance,
      enabled: () => true,
      paired: (token) => token === 'tok',
      replicaOn: () => true,
      hub: { lingerMs: 0, startTap: (cdp, onPayload) => startReplicaTap(cdp, (p) => (rawPayloads.push(p), onPayload(p))) }
    })
    server = http.createServer((request, response) => {
      void route.serveResource(request, response).then((handled) => {
        if (handled) return
        if (request.url === '/pay') return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SITE)
        if (request.url === '/phone.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
        if (request.url === '/phone') {
          return void response
            .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            .end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}#stage{width:390px;height:844px}</style><div id="stage"></div><script src="/phone.js"></script>')
        }
        response.writeHead(404).end()
      })
    })
    server.on('upgrade', (request: http.IncomingMessage, s: Duplex) => dispatchUpgrade(route, (_r, d) => d.destroy())(request, s))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir: path.join(root, 'profile'),
      width: 390,
      height: 844,
      tabs: [{ id: 'tab-a', url: `http://127.0.0.1:${port}/pay`, title: '' }],
      activeTabId: 'tab-a'
    })
    await instance.start()
    await until(async () => (await instance.evaluate('document.readyState')) === 'complete', 'the card page loads')
    // Does this Chrome copy the choice into <selectedcontent>? Without it, there is nothing to leak or test.
    supported = (await instance.evaluate(`document.querySelector('#pay selectedcontent').textContent.includes('PAY-07-Jul')`)) === true
    socket = new WebSocket(`ws://127.0.0.1:${port}/api/browser/${CARD}/replica?token=tok`)
    socket.addEventListener('message', (event) => void said.push(JSON.parse(String(event.data)) as ReplicaDown))
  }, 60_000)

  afterAll(async () => {
    socket?.close()
    route?.shutdown()
    await instance?.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const snapshotNode = async (): Promise<{ gen: number; node: RecorderNode }> => {
    const latest = (): number => Math.max(0, ...said.filter((m) => m.t === 'rhello').map((m) => m.gen))
    const text = (await until(() => joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === latest()), latest()), 'the snapshot arrives')) as string
    const events = JSON.parse(text) as { type: number; data: { node: RecorderNode } }[]
    const full = events.find((one) => one.type === 2)
    if (!full) throw new Error('no full snapshot')
    return { gen: latest(), node: full.data.node }
  }

  it('this Chrome mirrors the chosen option into <selectedcontent> (the leak is real here)', () => {
    process.stdout.write(`replica select: <selectedcontent> mirroring ${supported ? 'supported' : 'NOT supported'} by this Chrome\n`)
    expect(supported).toBe(true)
  })

  it('in the snapshot: the secret select keeps its list, but its <selectedcontent> is blank and no option is selected', async () => {
    const { node } = await snapshotNode()
    const pay = find(node, (one) => one.attributes?.id === 'pay') as RecorderNode
    const plain = find(node, (one) => one.attributes?.id === 'plain') as RecorderNode
    const payShown = find(pay, (one) => one.tagName === 'selectedcontent')
    const plainShown = find(plain, (one) => one.tagName === 'selectedcontent')
    expect(texts(payShown)).toBe('')
    expect(realChoices(JSON.stringify(pay))).toBe(0)
    // Selection signals on the select and its button do not travel either.
    expect(JSON.stringify(pay)).not.toContain('o07')
    expect(JSON.stringify(pay)).not.toContain('Expiry 07')
    expect(JSON.stringify(pay)).not.toContain('"data-state"')
    // Every option alike: no class, tabindex or style marks the chosen one.
    for (const mark of ['isSelected', 'tabindex', 'rgb(1,2,3)', '"opt"']) expect(JSON.stringify(pay), mark).not.toContain(mark)
    expect(JSON.stringify(plain)).toContain('isSelected')
    // The ordinary select's choice is put back by the page (maskAllInputs drops every option's selected).
    expect(JSON.stringify(plain)).toMatch(/"value":"07"[^}]*"selected":true|"selected":true[^}]*"value":"07"/)
    // And it reaches the main process for the ordinary select only.
    expect(payloadsSeen().some((p) => p.includes('"selected":true'))).toBe(true)
    const classic = find(node, (one) => one.attributes?.id === 'classic') as RecorderNode
    expect(realChoices(JSON.stringify(classic))).toBe(0)
    expect(pay.attributes?.value).toBe('')
    expect(texts(pay)).toContain('PAY-01-Jan')
    expect(texts(pay)).toContain('PAY-12-Dec')
    // The ordinary select shows its choice: the copy does carry <selectedcontent>.
    expect(texts(plainShown)).toContain('PLAIN-07-Jul')
  })

  it('on the phone, a secret select shows no choice at all: not the real one, and not a wrong one', async () => {
    const browser: Browser = await launchBrowser()
    try {
      const phone = await browser.open({ width: 390, height: 844, mobile: true })
      await phone.goto(`http://127.0.0.1:${port}/phone`)
      await phone.evaluate(`replica.start(${JSON.stringify(CARD)}, 'tok')`)
      await phone.until('replica.phase().kind === "native"', 'the copy is mounted')
      const copy = `document.querySelector('#stage iframe').contentDocument.querySelector('iframe').contentDocument`
      const seen = await phone.until<{ classicText: string; classicNoChoice: boolean; payNoChoice: boolean; pay: string; plain: string }>(
        `(() => { const d = ${copy}; const c = d && d.getElementById('classic'); if (!c) return null;
          const chosen = (s) => s.options[s.selectedIndex];
          return { classicText: chosen(c) ? chosen(c).text : '', classicNoChoice: !!chosen(c) && chosen(c).hasAttribute(${JSON.stringify(REPLICA_NO_CHOICE)}),
            payNoChoice: !!chosen(d.getElementById('pay')) && chosen(d.getElementById('pay')).hasAttribute(${JSON.stringify(REPLICA_NO_CHOICE)}),
            pay: d.querySelector('#pay selectedcontent').textContent, plain: d.querySelector('#plain selectedcontent').textContent } })()`,
        'the copy’s selects are built'
      )
      process.stdout.write(`replica select on the phone: ${JSON.stringify(seen)}\n`)
      // Neither the real choice nor the first option passed off as one: the copy's own empty "no choice".
      expect(seen.classicNoChoice).toBe(true)
      expect(seen.classicText).toBe('')
      expect(seen.payNoChoice).toBe(true)
      expect(seen.pay).toBe('')
      expect(seen.plain).toContain('PLAIN-07-Jul')
    } finally {
      await browser.close()
    }
  }, 60_000)

  it('a new choice, copied into <selectedcontent> by Chrome, does not travel; the ordinary select’s does', async () => {
    const { gen } = await snapshotNode()
    const before = said.length
    await instance.evaluate(`(() => { for (const [id, v] of [['pay', '12'], ['plain', '12']]) { const s = document.getElementById(id); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })) } return [document.querySelector('#pay selectedcontent').textContent, document.querySelector('#plain selectedcontent').textContent] })()`)
    const page = (await instance.evaluate(`document.querySelector('#pay selectedcontent').textContent`)) as string
    expect(page).toContain('PAY-12-Dec')
    const ops = await until(() => {
      const after = said.slice(before).filter((m): m is ReplicaMutations => m.t === 'rmut' && m.gen === gen).map((m) => m.ops).join('\n')
      return after.includes('PLAIN-12-Dec') ? after : null
    }, 'the ordinary select’s new choice is recorded')
    await sleep(300)
    const all = said.slice(before).filter((m): m is ReplicaMutations => m.t === 'rmut').map((m) => m.ops).join('\n')
    expect(ops).toContain('PLAIN-12-Dec')
    expect(all).not.toContain('PAY-12-Dec')
    expect(realChoices(all)).toBe(0)
    process.stdout.write(`replica select: ${all.length} bytes of changes after the choice, payment choice absent\n`)
  })

  it('an existing subtree moved into the secret select, and changed there, carries none of its text or selection signals', async () => {
    const { gen } = await snapshotNode()
    const before = said.length
    // Moved into a wrapper of the payment select, then its text and a selection attribute changed there.
    await instance.evaluate(`(() => { document.querySelector('#pay .w').append(document.getElementById('staging')); return true })()`)
    await sleep(200)
    await instance.evaluate(`(() => { const b = document.querySelector('#staging b'); b.firstChild.data = 'Amex'; document.getElementById('staging').setAttribute('aria-selected', 'false'); document.querySelector('#plain .w option').setAttribute('data-probe', 'plain-after-move'); return true })()`)
    const all = await until(() => {
      const ops = said.slice(before).filter((m): m is ReplicaMutations => m.t === 'rmut' && m.gen === gen).map((m) => m.ops).join('\n')
      // The ordinary select's change, made last, says the batch with the move's aftermath has arrived.
      return ops.includes('plain-after-move') ? ops : null
    }, 'the changes after the move are recorded')
    expect(all).toContain('staging')
    for (const leak of ['MOVED-', 'Visa', '-4242', 'Amex', 'aria-selected']) expect(all, leak).not.toContain(leak)
  })

  it('20 flips of a select between ordinary and secret cost at most a few full snapshots, and it settles masked', async () => {
    const gensBefore = new Set(said.filter((m) => m.t === 'rhello').map((m) => m.gen))
    for (let n = 0; n < 20; n += 1) {
      // Separate tasks, so the recorder sees each flip as its own change.
      await instance.evaluate(`document.getElementById('plain').setAttribute('autocomplete', ${JSON.stringify(n % 2 === 0 ? 'one-time-code' : 'off')})`)
      await sleep(40)
    }
    await instance.evaluate(`document.getElementById('plain').setAttribute('autocomplete', 'one-time-code')`)
    // It ends secret: whatever gen is on screen must come to draw it masked (at most one gap later).
    const settled = await until(
      async () => {
        const latest = Math.max(...said.filter((m) => m.t === 'rhello').map((m) => m.gen))
        const hello = [...said].reverse().find((m) => m.t === 'rhello' && m.gen === latest)
        if (!hello || (hello.t === 'rhello' && hello.picture === true)) return null
        const text = joinSnapshot(said.filter((m): m is ReplicaSnapshot => m.t === 'rsnap' && m.gen === latest), latest)
        return text !== null && text.includes('"plain"') && text.includes('one-time-code') ? text : null
      },
      'a gen draws the flipped select masked',
      15_000
    )
    const newGens = [...new Set(said.filter((m) => m.t === 'rhello').map((m) => m.gen))].filter((gen) => !gensBefore.has(gen))
    process.stdout.write(`replica select: 20 secrecy flips -> ${newGens.length} new gens (full snapshots)\n`)
    expect(newGens.length).toBeLessThanOrEqual(3)
    const events = JSON.parse(settled as string) as { type: number; data: { node: RecorderNode } }[]
    const plain = find(events.find((one) => one.type === 2)?.data.node as RecorderNode, (one) => one.attributes?.id === 'plain') as RecorderNode
    expect(texts(find(plain, (one) => one.tagName === 'selectedcontent'))).toBe('')
    expect(realChoices(JSON.stringify(plain))).toBe(0)
    expect(JSON.stringify(plain)).not.toContain('isSelected')
  }, 30_000)

  it('a select turned into a PAYMENT field (cc-exp-month): nothing of the page is handed over after, the card is the picture', async () => {
    const from = rawPayloads.length
    const before = said.length
    await instance.evaluate(`(() => { const s = document.getElementById('plain'); s.setAttribute('autocomplete', 'cc-exp-month'); s.value = '12'; document.title = 'Pay'; return true })()`)
    await sleep(600)
    await instance.evaluate(`(() => { document.body.appendChild(Object.assign(document.createElement('p'), { textContent: 'after-payment-text' })); return true })()`)
    await sleep(600)
    expect(rawPayloads.slice(from).filter((p) => p.startsWith('{"k":"ev"'))).toEqual([])
    expect(said.slice(before).some((m) => m.t === 'rsnap' || m.t === 'rmut')).toBe(false)
    expect(rawPayloads.slice(from).join('\n')).not.toContain('after-payment-text')
  }, 30_000)
})
