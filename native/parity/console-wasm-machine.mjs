// The built Wasm console into a machine, in Chrome: signed in, the gate opened
// by password, the account's machine read live through the relay, and entered.
// The backend is TestConsoleSignInToTheAccountsMachines's (core/console ·
// TestConsoleWasmFixture: consoletest's registry and relay, a fake Mac behind it),
// served on the console's own origin; the auth host's page is the fixture's
// Approve (the navigation there is answered with the console's return).
//
//   COOKREW_CONSOLE_LOCAL=1 COOKREW_API_ORIGIN=http://127.0.0.1:<C> \
//     COOKREW_AUTH_ORIGIN=https://auth.cookrew.test COOKREW_RELAY_ORIGINS= \
//     COOKREW_CONSOLE_VERSION=0.0.0-qa node scripts/console-wasm.mjs native/build/web <dir>
//   node native/parity/console-wasm-machine.mjs <cdp> <dir> <C> [shots]
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const [cdp, consoleDir, conArg, shotsArg] = process.argv.slice(2)
const C = Number(conArg)
const origin = `http://127.0.0.1:${C}`
const shots = shotsArg ?? tmpdir()
const native = new URL('..', import.meta.url).pathname
const fails = []
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? '  — ' + detail : ''}`)
  if (!ok) fails.push(what)
}
const fx = mkdtempSync(join(tmpdir(), 'crn-wasm-fx-'))
const go = spawn('go', ['test', './core/console', '-run', '^TestConsoleWasmFixture$', '-count=1', '-timeout', '15m'], { cwd: native, env: { ...process.env, COOKREW_WASM_FIXTURE: fx }, stdio: ['ignore', 'inherit', 'inherit'] })
for (let i = 0; i < 600 && !existsSync(join(fx, 'fixture.json')); i++) await sleep(250)
const f = JSON.parse(readFileSync(join(fx, 'fixture.json'), 'utf8'))
const serve = spawn('node', [join(native, 'parity/pages-serve.mjs'), consoleDir, String(C), '--api', f.registry, '--v2'], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((r) => serve.stdout.once('data', r))
const t = await tab(Number(cdp))
try {
  await t.send('Network.setCacheDisabled', { cacheDisabled: false })
  await t.size(1180, 760, { dsf: 1 })
  const logs = []
  t.on('Runtime.consoleAPICalled', (p) => logs.push(p.args.map((a) => a.value ?? a.description).join(' ')))
  await t.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
  // The auth host: the person approves there, and the browser comes back to the console.
  const trips = []
  await t.send('Fetch.enable', { patterns: [{ urlPattern: `${f.auth}/*`, requestStage: 'Request' }] })
  t.on('Fetch.requestPaused', async (p) => {
    const back = await (await fetch(`${f.helper}/approve?nav=${encodeURIComponent(p.request.url)}`, { method: 'POST' })).json()
    trips.push(p.request.url)
    const to = `${origin}/auth/complete?code=${encodeURIComponent(back.code)}&state=${encodeURIComponent(back.state)}`
    await t.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 302, responseHeaders: [{ name: 'Location', value: to }], body: '' })
  })
  await t.go(`${origin}/`)
  await t.until(`document.querySelector('.mygo-window canvas')`, 'the console', 60000)
  await sleep(2500)
  await t.clickAt(Number(process.env.SIGN_IN_X ?? 371), Number(process.env.SIGN_IN_Y ?? 487)) // Sign in, under the brand card
  await t.until(`location.origin === ${JSON.stringify(origin)} && !!localStorage.getItem('cr_console_session')`, 'signed in', 40000)
  check(trips.length === 1, 'Sign in goes to the auth host and comes back signed in', trips[0]?.slice(0, 60))
  await sleep(3500)
  await t.shot(join(shots, 'p3-wasm-machine-gate.png'))
  await t.clickAt(144, 134) // Use the account password (the gate)
  await t.until(`!!localStorage.getItem('cr_grant')`, 'the pass', 40000)
  check(trips.length === 2, 'the gate’s password trip comes back with the pass')
  // The machine read live through the relay: its door's key kept, its snapshot drawn.
  await t.until(`Object.keys(localStorage).some((k) => k.toLowerCase().includes(${JSON.stringify(f.machine)}))`, 'the machine’s key', 40000)
  await sleep(3000)
  await t.shot(join(shots, 'p3-wasm-machine-live.png'))
  check(true, 'Studio is read through the relay and its door’s key kept')
  await t.clickAt(Number(process.env.MACHINE_X ?? 300), Number(process.env.MACHINE_Y ?? 350))
  await t.until(`location.pathname.startsWith('/d/')`, 'inside the machine', 20000).catch(() => {})
  await sleep(4000)
  await t.shot(join(shots, 'p3-wasm-machine-inside.png'))
  const path = await t.value('location.pathname')
  check(path === `/d/${f.machine}` || path.startsWith(`/d/${f.machine}/`), 'a press on Studio enters it: the address names the machine', path)
  const panic = logs.findIndex((l) => /^panic|fatal error/.test(l))
  if (panic >= 0) console.log(logs.slice(panic, panic + 40).join('\n').slice(0, 4000))
  check(t.errors.length === 0 && panic < 0, 'no script errors, no panic', t.errors.join(' | ').slice(0, 300))
} catch (e) {
  check(false, 'the run', e.message)
  await t.shot(join(shots, 'p3-wasm-machine-fail.png')).catch(() => {})
} finally {
  await t.close().catch(() => {})
  serve.kill()
  writeFileSync(join(fx, 'stop'), '')
  await new Promise((r) => go.once('exit', r))
}
console.log(fails.length === 0 ? '\nPASSED' : `\nFAILED: ${fails.join('; ')}`)
process.exit(fails.length === 0 ? 0 : 1)
