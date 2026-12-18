// The Wasm console signs a test account in, in Chrome, against a real registry
// (native/packaging/qa-console-registry.ts) on loopback: nothing leaves the machine.
//
//   esbuild native/packaging/qa-console-registry.ts --bundle --platform=node --outfile=/tmp/x/reg.cjs
//   COOKREW_CONSOLE_LOCAL=1 COOKREW_API_ORIGIN=http://api.localhost:<R> \
//     COOKREW_AUTH_ORIGIN=http://auth.localhost:<R> COOKREW_RELAY_ORIGINS= \
//     COOKREW_CONSOLE_VERSION=0.0.0-qa node scripts/console-wasm.mjs native/build/web /tmp/x/console
//   esbuild native/parity/console-wasm-signin.ts --bundle --platform=node --format=esm --outfile=/tmp/x/signin.mjs
//   node /tmp/x/signin.mjs <cdp> /tmp/x/reg.cjs /tmp/x/console <R> <C> [shots]
//
// Walks: a test account made with its first device (the owner's Mac, kept here as a key
// and a token) → the console's Sign in (on the canvas) → the auth site: username and
// password → the ladder's "Approve on another device" → the owner's device approves it
// → back on the console, signed in; then a reload keeps the session, and the API knows
// the console as a device of the account. One line per claim; exits non-zero on any.
import { spawn } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deviceIdOf, type DeviceJwk } from '../../registry/src/auth-device-transaction'
// @ts-expect-error plain ESM helper
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const [cdp, regBundle, consoleDir, regArg, conArg, shotsArg] = process.argv.slice(2)
const R = Number(regArg), C = Number(conArg)
const shots = shotsArg ?? tmpdir()
const api = `http://api.localhost:${R}`
const consoleOrigin = `http://127.0.0.1:${C}`
const fails: string[] = []
const check = (ok: boolean, what: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? '  — ' + detail : ''}`)
  if (!ok) fails.push(what)
}
const here = new URL('.', import.meta.url).pathname
const kids = [
  spawn('node', [regBundle, mkdtempSync(join(tmpdir(), 'crn-qa-reg-')), String(R), consoleOrigin], { stdio: ['ignore', 'pipe', 'inherit'] }),
  spawn('node', [join(process.env.COOKREW_REPO ?? join(here, '../..'), 'native/parity/pages-serve.mjs'), consoleDir, String(C)], { stdio: ['ignore', 'pipe', 'inherit'] })
]
await Promise.all(kids.map((k) => new Promise((r) => k.stdout!.once('data', r))))
const call = async (method: string, url: string, body?: unknown, token?: string) => {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let json: any = null
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, body: json, text }
}

const t = await tab(Number(cdp))
try {
  // The test account and its first device, the owner's Mac.
  const username = 'qa-' + randomBytes(4).toString('hex')
  const password = 'Qa1!' + randomBytes(12).toString('hex')
  const pair = generateKeyPairSync('ed25519')
  const x = (pair.publicKey.export({ format: 'jwk' }) as { x: string }).x
  const jwk: DeviceJwk = { kty: 'OKP', crv: 'Ed25519', x }
  const made = await call('POST', `${api}/v2/accounts`, { username, password, device: { id: deviceIdOf(jwk), kind: 'desktop', name: 'QA Mac', jwk } })
  check(made.status === 201, 'a test account is made on the local registry', `@${username} ${made.status}`)
  const owner = String(made.body?.session?.token ?? '')

  await t.send('Network.setCacheDisabled', { cacheDisabled: false })
  await t.size(1180, 760, { dsf: 1 })
  await t.send('Storage.clearDataForOrigin', { origin: consoleOrigin, storageTypes: 'all' })
  await t.go(`${consoleOrigin}/`)
  await t.until(`document.querySelector('.mygo-window canvas')`, 'the console', 60000)
  await sleep(2500)
  // Sign in, on the canvas (the signed-out page at 1180×760).
  await t.clickAt(Number(process.env.SIGN_IN_X ?? 371), Number(process.env.SIGN_IN_Y ?? 487)) // under the brand card
  await t.until(`location.host === 'auth.localhost:${R}' && document.querySelector('input[name=password]')`, 'the auth site', 30000)
  check(true, 'Sign in on the console opens the auth site for this request', await t.value(`location.origin + location.pathname`))
  await t.value(`(() => {
    const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }
    set(document.querySelector('input[name=username]'), ${JSON.stringify(username)})
    set(document.querySelector('input[name=password]'), ${JSON.stringify(password)})
    ;[...document.querySelectorAll('button')].find((b) => b.type === 'submit').click()
  })()`)
  // A browser the account has not met climbs the ladder: ask the owner's device.
  await t.until(`[...document.querySelectorAll('button')].some((b) => /another device/i.test(b.textContent))`, 'the ladder', 20000)
  await t.value(`[...document.querySelectorAll('button')].find((b) => /another device/i.test(b.textContent)).click()`)
  let approval: any = null
  for (let i = 0; i < 40 && !approval; i++) {
    const listed = await call('GET', `${api}/v2/me/approvals`, undefined, owner)
    approval = Array.isArray(listed.body) ? listed.body[0] : null
    if (!approval) await sleep(250)
  }
  check(!!approval, 'the owner’s device is asked to approve the console', approval?.sentence ?? 'no approval')
  // The match the page shows is the one the owner confirms.
  const match = approval?.match ?? (await t.value(`(document.body.innerText.match(/\\b\\d{2}\\b/) || [])[0] || null`))
  const decided = await call('POST', `${api}/v2/me/approvals/${approval?.id}`, { decision: 'approve', match }, owner)
  check(decided.status === 204, 'the owner approves it', `${decided.status} ${decided.text.slice(0, 120)}`)
  await t.until(`location.origin === ${JSON.stringify(consoleOrigin)} && !!localStorage.getItem('cr_console_session')`, 'back on the console, signed in', 40000)
  await sleep(3000)
  await t.shot(join(shots, 'p3-wasm-console-signed-in.png'))
  const session = JSON.parse(await t.value(`localStorage.getItem('cr_console_session')`))
  check(!!session, 'back on the console with a session', `path ${await t.value('location.pathname')}`)
  // A reload keeps it, and the Wasm console still draws.
  await t.send('Page.reload')
  await sleep(4000)
  const kept = await t.value(`!!localStorage.getItem('cr_console_session') && !!document.querySelector('.mygo-window canvas') && !document.querySelector('.error')`)
  check(kept, 'a reload keeps the session and the console draws')
  const devices = await call('GET', `${api}/v2/me/devices`, undefined, owner)
  const browsers = Array.isArray(devices.body?.devices) ? devices.body.devices.filter((d: any) => d.kind === 'browser') : []
  check(browsers.length === 1, 'the account now has the console as a browser device', JSON.stringify(browsers.map((d: any) => d.name)))
  // PAIRING (/pair, P5's one code): the owner's device mints a phone code under the
  // password; a browser with nothing kept opens /pair#CODE and presses Pair; the
  // registry takes the code and the browser becomes a phone of the account.
  const minted = await call('POST', `${api}/v2/me/join-codes`, { current: password, purpose: 'phone' }, owner)
  const code = String(minted.body?.code ?? '')
  check(minted.status === 201 && code !== '', 'the owner’s device mints a phone pair code', `${minted.status} ${minted.text.slice(0, 120)}`)
  await t.send('Storage.clearDataForOrigin', { origin: consoleOrigin, storageTypes: 'all' })
  await t.go(`${consoleOrigin}/pair#${code}`)
  await t.until(`document.querySelector('.mygo-window canvas')`, 'the pair page', 60000)
  await sleep(3000)
  await t.shot(join(shots, 'p3-wasm-console-pair-code.png'))
  check((await t.value('location.hash')) === '', 'the code is taken off the address at once')
  const asked: string[] = []
  const reqs = new Map<string, string>()
  t.on('Network.requestWillBeSent', (p: any) => { if (p.request.url.includes('/v2/') || p.request.url.includes('/api/')) reqs.set(p.requestId, p.request.method + ' ' + new URL(p.request.url).pathname) })
  t.on('Network.responseReceived', (p: any) => { const r = reqs.get(p.requestId); if (r) asked.push(`${r} ${p.response.status}`) })
  await t.clickAt(Number(process.env.PAIR_X ?? 380), Number(process.env.PAIR_Y ?? 456))
  let phones: any[] = []
  for (let i = 0; i < 40 && phones.length === 0; i++) {
    await sleep(250)
    const listed = await call('GET', `${api}/v2/me/devices`, undefined, owner)
    phones = (listed.body?.devices ?? []).filter((d: any) => d.kind === 'phone')
  }
  await sleep(2500)
  await t.shot(join(shots, 'p3-wasm-console-paired.png'))
  console.log('pair calls:', asked.join(' | '))
  check(phones.length === 1, 'Pair spends the code: the browser is a phone of the account', JSON.stringify(phones.map((d: any) => d.name)))
  check(t.errors.length === 0, 'no script errors', t.errors.join(' | ').slice(0, 300))
} catch (e) {
  check(false, 'the run', (e as Error).message)
  await t.shot(join(shots, 'p3-wasm-console-signin-fail.png')).catch(() => {})
  console.log((await t.value(`location.href + '\\n' + document.body.innerText.slice(0, 600)`).catch(() => '')) as string)
} finally {
  await t.close().catch(() => {})
  for (const k of kids) k.kill()
}
console.log(fails.length === 0 ? '\nPASSED' : `\nFAILED: ${fails.join('; ')}`)
process.exit(fails.length === 0 ? 0 : 1)
