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
  // The account's own page (⋯ and the avatar's menu): a stand-in page, kept apart from the sign-in trips.
  const accountTrips = []
  await t.send('Fetch.enable', { patterns: [{ urlPattern: `${f.auth}/*`, requestStage: 'Request' }] })
  t.on('Fetch.requestPaused', async (p) => {
    if (new URL(p.request.url).pathname === '/account') {
      accountTrips.push(p.request.url)
      await t.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from('<p>account</p>').toString('base64') })
      return
    }
    // What the stand-in page asks for itself (its icon) is no sign-in.
    if (p.resourceType !== 'Document') {
      await t.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 404, body: '' })
      return
    }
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

  // THE DEVICES LEVEL'S BAR (ConsoleHeaderTools.tsx): `/`, the BOARD over every machine, ⋯, the account's menu.
  const devices = async () => {
    await t.go(`${origin}/`)
    await t.until(`document.querySelector('.mygo-window canvas') && location.pathname === '/'`, 'the Devices level', 60000)
    await sleep(6000) // Studio read again through the relay
  }
  const press = async (key, code, vk, text) => {
    await t.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) })
    await t.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
  }
  const type = (text) => t.send('Input.insertText', { text })
  await devices()
  await press('/', 'Slash', 191, '/')
  await sleep(600)
  await t.shot(join(shots, 'p3-wasm-devices-board.png'))
  await type('builder')
  await sleep(600)
  await t.shot(join(shots, 'p3-wasm-devices-search.png'))
  await press('Enter', 'Enter', 13)
  await t.until(`location.pathname.startsWith('/d/')`, 'the row opened', 20000).catch(() => {})
  await sleep(1500)
  const agentPath = await t.value('location.pathname')
  check(agentPath === `/d/${f.machine}/w/w1/a/a2`, '`/` opens the search over every machine; “builder” + Enter opens Builder in Studio’s crew, in full', agentPath)
  await devices()
  await t.clickAt(981, 24) // the box on the bar
  await sleep(600)
  await type('github')
  await sleep(600)
  await press('Enter', 'Enter', 13)
  await t.until(`location.pathname.startsWith('/d/')`, 'the browser opened', 20000).catch(() => {})
  await sleep(1500)
  const itemAt = await t.value('location.pathname + location.search')
  check(itemAt === `/d/${f.machine}/w/w1?side=items&item=b1`, 'a press on the box, “github” + Enter opens the browser at its own full view', itemAt)
  await devices()
  await press('/', 'Slash', 191, '/')
  await sleep(400)
  await type('ada')
  await sleep(300)
  await press('Escape', 'Escape', 27)
  await sleep(300)
  await press('Escape', 'Escape', 27)
  await sleep(300)
  await press('/', 'Slash', 191, '/')
  await sleep(400)
  await type('pull')
  await sleep(300)
  await press('Enter', 'Enter', 13)
  await t.until(`location.pathname.startsWith('/d/')`, 'the item opened', 20000).catch(() => {})
  await sleep(1200)
  const escAt = await t.value('location.pathname + location.search')
  check(escAt === `/d/${f.machine}/w/w1?side=items&item=b1`, 'Esc clears the query, a second Esc folds the board; `/` opens it fresh (“pull” finds the browser)', escAt)
  await devices()
  await t.clickAt(1149, 24) // ⋯
  await sleep(600)
  await t.shot(join(shots, 'p3-wasm-devices-more.png'))
  await t.clickAt(1060, 99) // ⋯ · Account & security
  await t.until(`location.pathname === '/account'`, 'the account page', 15000).catch(() => {})
  check(accountTrips.length === 1 && (await t.value('location.href')) === `${f.auth}/account`, '⋯ · Account & security goes to the auth host’s account page', accountTrips[0])
  await devices()
  await t.clickAt(1114, 24) // the avatar
  await sleep(600)
  await t.shot(join(shots, 'p3-wasm-devices-account.png'))
  await t.clickAt(1000, 105) // its menu · Account & security
  await t.until(`location.pathname === '/account'`, 'the account page', 15000).catch(() => {})
  check(accountTrips.length === 2, 'the avatar’s menu · Account & security goes there too', accountTrips[1])

  // THE DEVICES LEVEL'S PROMPT BOX (ConsolePrompt.tsx): "New agent in Cookrew…", Enter makes it on Studio.
  await devices()
  await t.shot(join(shots, 'p3-wasm-devices-prompt.png'))
  await t.clickAt(Number(process.env.PROMPT_X ?? 640), Number(process.env.PROMPT_Y ?? 724)) // the words
  await sleep(400)
  await type('fix the login page')
  await sleep(400)
  await press('Enter', 'Enter', 13)
  const made = async () => (await (await fetch(`${f.mac}/__log`)).json()).filter((l) => l.path === '/api/terminals' && l.body)
  for (let i = 0; i < 40 && (await made()).length === 0; i++) await sleep(250)
  await sleep(800)
  await t.shot(join(shots, 'p3-wasm-devices-prompt-sent.png'))
  const sent = await made()
  check(sent.length === 1 && sent[0].seat === 'w1' && sent[0].body.prompt === 'fix the login page' && sent[0].body.preset === 'Claude Code' && sent[0].body.autoName === true,
    'the prompt box: typed words + Enter make one agent in Cookrew on Studio, through the relay, with the last harness', JSON.stringify(sent).slice(0, 200))
  check((await t.value('location.pathname')) === '/', 'the level stays where it is after the make')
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
