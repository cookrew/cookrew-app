// The Wasm console preview, checked the way a visitor meets it: the deploy's
// files and headers, a cold and a warm load in Chrome, the deep links, a
// tab that was on the React console when the Wasm one was deployed, and a press.
//
//   node native/parity/console-wasm-check.mjs <cdp port> <port> <react dir> <wasm dir> <source .wasm> [shots dir]
//
// Builds: <react dir> = `npm run console:build` output, <wasm dir> =
// scripts/console-wasm.mjs output, both with COOKREW_CONSOLE_LOCAL=1 and
// COOKREW_AUTH_ORIGIN=http://127.0.0.1:9 (the Sign in press is seen leaving for it;
// nothing answers there). Serves them itself with parity/pages-serve.mjs on <port>
// (the React build first, then a "deploy" of the Wasm one). One line per claim;
// exits non-zero on any failure.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const [cdpArg, portArg, reactDir, wasmDir, source, shotsArg] = process.argv.slice(2)
const cdp = Number(cdpArg)
const port = Number(portArg)
const base = `http://127.0.0.1:${port}`
const shots = shotsArg ?? new URL('./out/', import.meta.url).pathname
const fails = []
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? '  — ' + detail : ''}`)
  if (!ok) fails.push(what)
}
const sha = (b) => createHash('sha256').update(b).digest('hex')
const MiB = 1024 * 1024

// ── 1. the files ────────────────────────────────────────────────────────────
const html = readFileSync(join(wasmDir, 'index.html'), 'utf8')
const bootPath = /src="(\/assets\/console-boot\.[0-9a-f]{64}\.js)"/.exec(html)?.[1]
const boot = bootPath ? readFileSync(join(wasmDir, bootPath), 'utf8') : ''
const shards = JSON.parse(/const urls = (\[[^\]]*\])/.exec(boot)?.[1] ?? '[]')
const whole = Buffer.concat(shards.map((s) => readFileSync(join(wasmDir, s))))
check(shards.length > 1 && shards.every((s) => readFileSync(join(wasmDir, s)).length <= 25 * MiB), 'every Wasm part fits a Pages file (≤ 25 MiB)', `${shards.length} parts, largest ${(Math.max(...shards.map((s) => readFileSync(join(wasmDir, s)).length)) / MiB).toFixed(1)} MiB`)
check(shards.every((s) => s.includes(sha(readFileSync(join(wasmDir, s))))), 'each part is named by its own content')
check(sha(whole) === sha(readFileSync(source)), 'the parts in order are the built module, byte for byte', `${whole.length} bytes`)
const version = JSON.parse(readFileSync(join(wasmDir, 'version.json'), 'utf8'))
const build = /name="cookrew-build" content="([^"]+)"/.exec(html)?.[1]
check(version.build === build && /^\d+\.\d+\.\d+/.test(version.version), 'version.json carries the version and the page’s build', JSON.stringify(version))
const scripts = [...html.matchAll(/<script [^>]*src="([^"]+)"[^>]*>/g)]
// wasm_exec and the boot; the replica stage's bundle is named (and pinned) for later, not loaded.
const replicaMeta = /<meta name="cookrew-replica" content="([^"]+)" data-integrity="(sha384-[^"]+)"/.exec(html)
check(scripts.length === 2 && scripts.every(([tag]) => /integrity="sha384-/.test(tag)) && !/<script>/.test(html) &&
  !!replicaMeta && replicaMeta[2] === `sha384-${createHash('sha384').update(readFileSync(join(wasmDir, replicaMeta[1]))).digest('base64')}`,
  'only the deploy’s own scripts, each pinned, nothing inline; the replica bundle named and pinned, not loaded')
check(readdirSync(wasmDir).every((f) => !f.endsWith('.wasm')) && readdirSync(join(wasmDir, 'assets/wasm')).length === shards.length, 'no unsplit module and no stray part in the deploy')

// ── a host: the React console now, the Wasm one after the "deploy" ─────────
const server = spawn('node', [new URL('./pages-serve.mjs', import.meta.url).pathname, reactDir, String(port), '--swap', wasmDir], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((r) => server.stdout.once('data', r))
const deploy = () => fetch(base + '/__swap', { method: 'POST' })
const t = await tab(cdp)
try {
  await t.send('Network.setCacheDisabled', { cacheDisabled: false })
  await t.size(1180, 760, { dsf: 1 })
  const logs = []
  t.on('Runtime.consoleAPICalled', (p) => logs.push(p.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200)))
  // Resolved by the next load event: a navigation is waited for, not raced.
  let loaded = null
  t.on('Page.loadEventFired', () => { const r = loaded; loaded = null; r?.() })
  const nextLoad = () => new Promise((r) => { loaded = r })
  const reload = async () => { const done = nextLoad(); await t.send('Page.reload'); await done; await sleep(1500) }
  const fresh = async () => {
    await t.send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' })
    await t.send('Network.clearBrowserCache')
  }
  // A load, counted: bytes on the wire, and what came from a cache.
  const load = async (url) => {
    const req = new Map()
    let wire = 0, wasmWire = 0, wasmCached = 0
    const on = { sent: (p) => req.set(p.requestId, { url: p.request.url }), got: (p) => { const r = req.get(p.requestId); if (r) Object.assign(r, { disk: p.response.fromDiskCache, sw: p.response.fromServiceWorker, type: p.response.mimeType }) }, done: (p) => { const r = req.get(p.requestId); if (!r) return; wire += p.encodedDataLength; if (r.url.includes('/assets/wasm/')) { if (r.disk || p.encodedDataLength < 1024) wasmCached++; else wasmWire += p.encodedDataLength } } }
    t.on('Network.requestWillBeSent', (p) => on.sent(p)); t.on('Network.responseReceived', (p) => on.got(p)); t.on('Network.loadingFinished', (p) => on.done(p))
    const started = Date.now()
    const done = nextLoad()
    await t.send('Page.navigate', { url })
    await done
    await t.until(`document.querySelector('.mygo-window canvas') || document.querySelector('.error') || document.querySelector('#root > *')`, 'the page started', 60000)
    const ms = Date.now() - started
    await sleep(2500)
    on.sent = on.got = on.done = () => {}
    return { ms, wire, wasmWire, wasmCached }
  }
  const page = () => t.value(`JSON.stringify({ wasm: !!document.querySelector('.mygo-window canvas'), react: !!document.querySelector('#root > *'), error: document.querySelector('.error')?.textContent ?? null, build: document.querySelector('meta[name=cookrew-build]')?.content ?? null, path: location.pathname })`).then(JSON.parse)

  // ── 2. a tab on the React console, then the Wasm deploy ────────────────────
  await fresh()
  await load(base + '/')
  await t.until(`navigator.serviceWorker.getRegistration().then((r) => !!r && !!r.active && !r.installing)`, 'the React worker active', 20000)
  await reload()
  const before = await page()
  check(before.react && !before.wasm, 'the tab is on the React console, its worker in control', JSON.stringify(before))
  await deploy()
  const headers = async (path) => { const r = await fetch(base + path); await r.arrayBuffer(); return { type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), csp: r.headers.get('content-security-policy') ?? '' } }
  const part = await headers(shards[0])
  check(part.type === 'application/wasm' && /immutable/.test(part.cache ?? '') && /max-age=31536000/.test(part.cache ?? ''), 'a part is application/wasm, cached a year, immutable', JSON.stringify(part))
  for (const p of ['/', '/version.json', '/sw.js']) { const h = await headers(p); check(/no-cache/.test(h.cache ?? ''), `${p} is asked for every time`, h.cache ?? 'none') }
  const shell = await headers('/')
  check(/script-src 'self' 'wasm-unsafe-eval'/.test(shell.csp) && !/'unsafe-eval'/.test(shell.csp) && !/script-src[^;]*'unsafe-inline'/.test(shell.csp), 'the policy runs Wasm, and still no eval or inline script', /script-src[^;]*/.exec(shell.csp)?.[0])
  // The reload the person makes: the old worker answers it from its cache, the browser finds the new one, which takes over.
  await reload()
  const first = await page()
  check(first.react, 'the reload right after the deploy is still answered by the old worker (its cache)', JSON.stringify(first))
  // Installed (its cache holds the page) and the only worker left (skipWaiting + claim).
  await t.until(`caches.keys().then((ks) => ks.find((n) => n.includes('-wasm-'))).then((k) => k && caches.open(k).then((c) => c.match('/'))).then((hit) => !!hit && navigator.serviceWorker.getRegistration().then((r) => !!r && !!r.active && !r.waiting && !r.installing))`, 'the Wasm worker took over', 60000)
  const second = await load(base + '/')
  const after = await page()
  check(after.wasm && !after.react && after.build === build && !after.error, 'the second load after the deploy is the Wasm console, without the person pressing anything', JSON.stringify(after))
  const kept = JSON.parse(await t.value(`caches.keys().then((k) => JSON.stringify(k))`))
  check(kept.filter((k) => k.startsWith('cookrew-console-')).length <= 2 && kept.some((k) => k.includes('-wasm-')), 'the worker keeps its own cache and at most the one before', kept.join(', '))
  const held = JSON.parse(await t.value(`caches.keys().then((ks) => Promise.all(ks.map((k) => caches.open(k).then((c) => c.keys())))).then((all) => JSON.stringify(all.flat().map((r) => r.url).filter((u) => u.includes('/assets/wasm/')).length))`))
  check(held === 0, 'the module’s parts stay out of the worker’s cache (the HTTP cache holds them)', `${held} part(s) in Cache Storage`)
  void second

  // ── 3. cold and warm ───────────────────────────────────────────────────────
  await fresh()
  const cold = await load(base + '/')
  await t.shot(join(shots, 'p3-wasm-console-cold.png'))
  const coldPage = await page()
  check(coldPage.wasm && !coldPage.error, 'a cold load starts the Wasm console', `${cold.ms} ms to the first frame, ${(cold.wire / MiB).toFixed(1)} MiB on the wire (module ${(cold.wasmWire / MiB).toFixed(2)} MiB, brotli)`)
  // The same first visit on a home line (40 Mbit/s down, 40 ms): what a person waits.
  await fresh()
  await t.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 40e6 / 8, uploadThroughput: 10e6 / 8 })
  const home = await load(base + '/')
  await t.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  check((await page()).wasm, 'a first visit on a 40 Mbit/s, 40 ms line', `${(home.ms / 1000).toFixed(1)} s to the first frame, ${(home.wire / MiB).toFixed(2)} MiB on the wire (brotli)`)
  const warm = await load(base + '/')
  check(warm.wasmWire === 0 && warm.wasmCached === shards.length, 'a warm load takes every part from the cache', `${warm.ms} ms, ${(warm.wire / 1024).toFixed(0)} KiB on the wire, ${warm.wasmCached}/${shards.length} parts cached`)

  // ── 4. deep links ──────────────────────────────────────────────────────────
  const token = (await import('node:crypto')).randomBytes(32).toString('base64url') // the shape of a room invite token
  await load(`${base}/invite/${token}`)
  const invite = await page()
  const keptToken = await t.value(`JSON.stringify(Object.keys(sessionStorage).some((k) => (sessionStorage.getItem(k) || '').includes(${JSON.stringify(token)})))`).then(JSON.parse)
  await t.shot(join(shots, 'p3-wasm-console-invite.png'))
  check(invite.wasm && invite.path === '/invite' && keptToken, '/invite/<token> opens the console, the token taken off the address and kept for the tab', JSON.stringify(invite))
  await load(`${base}/pair`)
  const pair = await page()
  await t.shot(join(shots, 'p3-wasm-console-pair.png'))
  check(pair.wasm && pair.path === '/pair' && !pair.error, '/pair opens the console on its pairing page', JSON.stringify(pair))

  // ── 5. a press ─────────────────────────────────────────────────────────────
  await load(base + '/')
  let asked = null
  t.on('Network.requestWillBeSent', (p) => { if (!asked && p.request.url.startsWith('http://127.0.0.1:9/')) asked = `${p.request.method} ${p.request.url}` })
  // Sign in, where the signed-out page draws it at 1180×760 (parity/out/p3-wasm-console-cold.png):
  // under the brand card since 0.8.x.
  await t.clickAt(Number(process.env.SIGN_IN_X ?? 371), Number(process.env.SIGN_IN_Y ?? 487))
  await sleep(2500)
  check(asked?.includes('/v2/auth/requests') ?? false, 'Sign in, pressed on the canvas, asks the API host to start a sign-in', asked ?? 'no request')
  check(t.errors.length === 0 && !logs.some((l) => /panic|Content Security Policy/.test(l)), 'no script errors, no panic, no policy refusal', [...t.errors, ...logs.filter((l) => /panic|Security/.test(l))].join(' | ').slice(0, 300))
} catch (e) {
  check(false, 'the run', e.message)
} finally {
  await t.close().catch(() => {})
  server.kill()
}
console.log(fails.length === 0 ? '\nPASSED' : `\nFAILED: ${fails.join('; ')}`)
process.exit(fails.length === 0 ? 0 : 1)
