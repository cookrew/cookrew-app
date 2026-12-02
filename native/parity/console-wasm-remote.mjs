// The Wasm console as a deployed host serves it (a Pages preview), measured in
// Chrome: a cold first visit (wire bytes, time to the first frame), the same on
// a 40 Mbit/s · 40 ms line, a warm visit, and the deep links. Presses nothing
// that would reach an account host: interaction is console-wasm-check.mjs's.
//
//   node native/parity/console-wasm-remote.mjs <cdp port> <https://…pages.dev> [shots dir]
//


import { join } from 'node:path'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const [cdpArg, base, shotsArg] = process.argv.slice(2)
const shots = shotsArg ?? new URL('./out/', import.meta.url).pathname
const fails = []
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? '  — ' + detail : ''}`)
  if (!ok) fails.push(what)
}
const MiB = 1024 * 1024
const t = await tab(Number(cdpArg))
try {
  await t.send('Network.setCacheDisabled', { cacheDisabled: false })
  await t.size(1180, 760, { dsf: 1 })
  let loaded = null
  t.on('Page.loadEventFired', () => { const r = loaded; loaded = null; r?.() })
  const origin = new URL(base).origin
  const fresh = async () => {
    await t.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
    await t.send('Network.clearBrowserCache')
  }
  const load = async (url) => {
    const req = new Map()
    let wire = 0, parts = 0, cached = 0
    let on = true
    t.on('Network.requestWillBeSent', (p) => on && req.set(p.requestId, p.request.url))
    t.on('Network.responseReceived', (p) => { if (on && req.get(p.requestId)?.includes('/assets/wasm/') && (p.response.fromDiskCache || p.response.fromServiceWorker)) cached++ })
    t.on('Network.loadingFinished', (p) => { if (!on || !req.has(p.requestId)) return; wire += p.encodedDataLength; if (req.get(p.requestId).includes('/assets/wasm/')) parts++ })
    const started = Date.now()
    const done = new Promise((r) => { loaded = r })
    await t.send('Page.navigate', { url })
    await done
    await t.until(`document.querySelector('.mygo-window canvas') || document.querySelector('.error')`, 'the first frame', 120000)
    // The canvas is there; the first frame is drawn on the next animation frame.
    await t.value(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`)
    const ms = Date.now() - started
    await sleep(2000)
    on = false
    return { ms, wire, parts, cached }
  }
  const page = () => t.value(`JSON.stringify({ wasm: !!document.querySelector('.mygo-window canvas'), error: document.querySelector('.error')?.textContent ?? null, path: location.pathname, build: document.querySelector('meta[name=cookrew-build]')?.content })`).then(JSON.parse)

  await fresh()
  const cold = await load(base + '/')
  await t.shot(join(shots, 'p3-wasm-preview-cold.png'))
  const p0 = await page()
  check(p0.wasm && !p0.error, 'cold first visit draws the console', `${cold.ms} ms to the first frame, ${(cold.wire / MiB).toFixed(2)} MiB on the wire, ${cold.parts} parts fetched`)

  await fresh()
  await t.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 40e6 / 8, uploadThroughput: 10e6 / 8 })
  const home = await load(base + '/')
  await t.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  check((await page()).wasm, 'first visit on a 40 Mbit/s · 40 ms line', `${(home.ms / 1000).toFixed(1)} s to the first frame, ${(home.wire / MiB).toFixed(2)} MiB`)

  const warm = await load(base + '/')
  check(warm.cached === 5 || warm.parts === 0 || warm.wire < 200 * 1024, 'warm visit takes the module from the cache', `${warm.ms} ms, ${(warm.wire / 1024).toFixed(0)} KiB on the wire, ${warm.cached} parts from cache`)

  const token = (await import('node:crypto')).randomBytes(32).toString('base64url')
  await load(`${base}/invite/${token}`)
  const inv = await page()
  const kept = await t.value(`Object.values(sessionStorage).some((v) => (v || '').includes(${JSON.stringify(token)}))`)
  await t.shot(join(shots, 'p3-wasm-preview-invite.png'))
  check(inv.wasm && inv.path === '/invite' && kept, '/invite/<token> lands on the console, token off the address and kept', JSON.stringify(inv))
  await load(`${base}/pair`)
  const pair = await page()
  await t.shot(join(shots, 'p3-wasm-preview-pair.png'))
  check(pair.wasm && pair.path === '/pair' && !pair.error, '/pair lands on the pairing page', JSON.stringify(pair))
  check(t.errors.length === 0, 'no script errors', t.errors.join(' | ').slice(0, 300))
} catch (e) {
  check(false, 'the run', e.message)
} finally {
  await t.close().catch(() => {})
}
console.log(fails.length === 0 ? '\nPASSED' : `\nFAILED: ${fails.join('; ')}`)
process.exit(fails.length === 0 ? 0 : 1)
