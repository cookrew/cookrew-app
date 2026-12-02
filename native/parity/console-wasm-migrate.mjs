// A tab on the React console when the Wasm one is deployed over it, on a real host.
//
//   node native/parity/console-wasm-migrate.mjs <cdp port> <url> <phase>
//
// phase "react": opens <url> (the React build is deployed there), waits for its worker,
// and leaves the tab open (writes its target id to /tmp/crn-wasmprev/migrate-tab).
// phase "wasm": after the Wasm build is deployed to the same branch, reloads that same
// tab and reports what each load shows, until the Wasm console is drawn.
import { readFileSync, writeFileSync } from 'node:fs'
import { sleep } from '../../scripts/site-demo/cdp.mjs'

const [cdpArg, url, phase] = process.argv.slice(2)
const cdp = Number(cdpArg)
const keep = '/tmp/crn-wasmprev/migrate-tab'
let target
if (phase === 'react') {
  target = await (await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`, { method: 'PUT' })).json()
  writeFileSync(keep, target.id)
} else {
  const id = readFileSync(keep, 'utf8').trim()
  target = (await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json()).find((x) => x.id === id)
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => { ws.onopen = r })
let n = 0
const waiting = new Map()
const loads = []
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data))
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id) }
  if (m.method === 'Page.loadEventFired') loads.shift()?.()
}
const send = (method, params = {}) => new Promise((r) => { const i = ++n; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
const value = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
const loaded = () => new Promise((r) => loads.push(r))
await send('Page.enable')
await send('Runtime.enable')
const state = () => value(`navigator.serviceWorker.getRegistration().then(async (r) => JSON.stringify({ react: !!document.querySelector('#root > *'), wasm: !!document.querySelector('.mygo-window canvas'), build: document.querySelector('meta[name=cookrew-build]')?.content, worker: r?.active ? 'active' : 'none', waiting: !!r?.waiting, caches: (await caches.keys()).join(',') }))`)
if (phase === 'react') {
  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 760, deviceScaleFactor: 1, mobile: false })
  const l = loaded(); await send('Page.navigate', { url }); await l
  for (let i = 0; i < 40 && !(await value(`!!navigator.serviceWorker.controller`)); i++) {
    if (i === 10) { const r = loaded(); await send('Page.reload'); await r }
    await sleep(500)
  }
  console.log('react tab:', await state())
} else {
  let shown = ''
  for (let i = 1; i <= 4; i++) {
    const l = loaded(); await send('Page.reload'); await l
    await sleep(4000)
    shown = await state()
    console.log(`reload ${i}:`, shown)
    if (JSON.parse(shown).wasm) break
  }
  await send('Target.closeTarget', { targetId: target.id }).catch(() => {})
  process.exit(JSON.parse(shown).wasm ? 0 : 1)
}
ws.close()
