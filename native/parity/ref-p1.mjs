// P1's references: the account, first-run, routing, re-auth and launch-settings
// surfaces, shot from the renderer on the reference fixture at 1180×760, ×1, light.
//
//   REF_PORT=5401 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9341 --user-data-dir=/tmp/crn-ref-mygo-p1
//   node native/parity/ref-p1.mjs [cdp port] [page port] [shot …]   → parity/ref/p1-<shot>.png
//
// Each shot opens the page with `?scene=<name>` (ref-fixture/scenes.ts answers the
// account:* bridge from ref-fixture/account-scenes.json, which the Go parity test
// answers from too), then walks to the surface.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const port = Number(process.argv[2] ?? 9341)
const page = Number(process.argv[3] ?? 5401)
const only = process.argv.slice(4)
const ref = (name) => fileURLToPath(new URL(`./ref/${name}`, import.meta.url))
const out = (name) => fileURLToPath(new URL(`./out/${name}`, import.meta.url))
/** Shots whose surface is not a dialog: what else to dump. */
const DUMP_EXTRA = { askjoin: '.cr-acct-firstrun, .cr-acct-firstrun *', join: '.cr-acct-firstrun, .cr-acct-firstrun *' }

const click = (t, sel, text) =>
  t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)

/** name → [query, steps(t)] */
const profileTab = (tab) => async (t, click) => {
  if (!(await click('.cr-acct-avatar'))) return false
  await sleep(1200)
  if (tab !== 'PROFILE' && !(await click('.cr-acct-tab', tab))) return false
  await sleep(1200)
}
export const SHOTS = {
  'profile': ['?scene=signed-in', profileTab('PROFILE')],
  'profile-devices': ['?scene=signed-in', profileTab('DEVICES')],
  'profile-requests': ['?scene=signed-in', profileTab('REQUESTS')],
  'profile-security': ['?scene=signed-in', profileTab('SECURITY')],
  'profile-workspaces': ['?scene=signed-in', profileTab('WORKSPACES')],
  'profile-seats': ['?scene=signed-in', profileTab('SEATS & TEAMS')],
  // The authenticator sheet: SECURITY → the second FACTOR row's ADD (TotpSheet).
  'totp': ['?scene=signed-in', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('.cr-acct-tab', 'SECURITY'))) return false
    await sleep(1200)
    const hit = await t.value(`(() => { const row = [...document.querySelectorAll('.cr-acct-secrow')].find((r) => (r.textContent || '').includes('authenticator')); if (!row) return false; const b = [...row.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'ADD'); if (!b) return false; b.click(); return true })()`)
    if (!hit) return false
    await sleep(1500)
  }],
  // The forms behind the browser page: a registry with no sign-in page answers
  // unsupported, and the sheet falls back to SheetPanes (sign-in + register).
  'signin': ['?scene=signed-out', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'SIGN IN IN YOUR BROWSER'))) return false
    await sleep(2500)
  }],
  'register': ['?scene=signed-out', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'SIGN IN IN YOUR BROWSER'))) return false
    await sleep(2500)
    if (!(await click('.cr-acct-tab', 'CREATE ACCOUNT'))) return false
    await sleep(1800)
  }],
  // A new machine that has no password yet: the card that asks for one (over everything).
  'setpass': ['?scene=setpass', async () => {}],
  // A provider identity nobody has claimed: HandleCard asks for a name.
  'handle': ['?scene=handle', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'SIGN IN IN YOUR BROWSER'))) return false
    await sleep(2500)
    if (!(await click('button', 'CONTINUE WITH GITHUB'))) return false
    await sleep(2500)
  }],
  // A code from another device: the account sheet's last button opens FirstRunCard on its join half.
  'askjoin': ['?scene=signed-out', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'Have a code from another device?'))) return false
    await sleep(1500)
  }],
  // The code typed and offered: JoinCard shows it and spends it on one press.
  'join': ['?scene=signed-out', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'Have a code from another device?'))) return false
    await sleep(1500)
    await t.value(`(() => { const el = document.querySelector('.cr-acct-firstrun input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '7kq4 m2xb'); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(600)
    if (!(await click('.cr-acct-firstrun button', 'JOIN'))) return false
    await sleep(1500)
  }],
  // The browser trip out: BrowserPane's wait, until the page answers.
  'onpage': ['?scene=onpage', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'SIGN IN IN YOUR BROWSER'))) return false
    await sleep(1500)
  }],
  // The password was right and the account wants a second factor: the ladder in the resume card.
  'ladder': ['?scene=ladder', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('button', 'SIGN IN AGAIN IN YOUR BROWSER'))) return false
    await sleep(1500)
    await t.value(`(() => { const el = document.querySelector('.cr-acct-resume input[type=password]'); if (!el) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, 'a long enough password'); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(500)
    if (!(await click('.cr-acct-resume button', 'CARRY ON'))) return false
    await sleep(1500)
  }],
  // ⋯ → Launch settings: this machine's launch choices (LaunchSettingsSheet).
  'launch': ['?scene=launch', async (t, click) => {
    if (!(await click('.cr-more-btn'))) return false
    await sleep(900)
    if (!(await click('.cr-more-item', 'Launch settings'))) return false
    await sleep(1500)
  }],
  // A session that ended: the resume card sits under the tabs, above every tab's own reads.
  'resume': ['?scene=expired', profileTab('PROFILE')],
  // A password the registry demands changing: NewPasswordCard at the card's head.
  'mustchange': ['?scene=mustchange', profileTab('SECURITY')],
  // The authenticator sheet once enrolment answers: the QR (QrCode) and the secret.
  'totpqr': ['?scene=totpqr', (t, click) => SHOTS.totp[1](t, click)],
  // An account just created here: AccountSurface's own security sheet (SecurityCard, then DONE).
  'created': ['?scene=created', async (t, click) => {
    if (!(await click('.cr-acct-avatar'))) return false
    await sleep(1200)
    if (!(await click('.cr-acct-tab', 'CREATE ACCOUNT'))) return false
    await sleep(900)
    const hit = await t.value(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => /BROWSER/.test(x.textContent || '')); if (!b) return false; b.click(); return true })()`)
    if (!hit) return false
    await sleep(2500)
  }],
  // Locked: the lock covers everything, sheets too (LockScreen).
  'lock': ['?scene=locked', async () => {}],
  // Signed out: the avatar's door is the account sheet (AccountSheet + SheetPanes + ProviderButtons).
  'account': ['?scene=signed-out', async (t, click) => { if (!(await click('.cr-acct-avatar'))) return false; await sleep(1200) }],
}

for (const [name, [query, walk]] of Object.entries(SHOTS)) {
  if (only.length && !only.includes(name)) continue
  const t = await tab(port)
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${page}/${query}`)
  await sleep(6000)
  const ok = await walk(t, (sel, text) => click(t, sel, text))
  if (ok === false) console.log(name, 'walk failed')
  await sleep(900)
  await t.shot(ref(`p1-${name}.png`))
  // Every drawn element of the open dialog(s): where, which font, which colours — what the Go port matches.
  const rects = await t.value(`[...document.querySelectorAll('[role=dialog], [role=dialog] *, ${DUMP_EXTRA[name] ?? '.cr-p1-none'}')].filter((e) => e.getClientRects().length).map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').slice(0, 60); return { tag: e.tagName.toLowerCase(), cls: String(e.className?.baseVal ?? e.className).slice(0, 60), text: own, x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10, font: s.font, ls: s.letterSpacing, color: s.color, bg: s.backgroundColor, border: s.borderTop + ' r' + s.borderRadius, shadow: s.boxShadow, pad: s.padding, op: s.opacity } })`)
  writeFileSync(out(`p1-${name}-rects.json`), JSON.stringify(rects, null, 0).replaceAll('},{', '},\n{'))
  console.log('shot', `p1-${name}.png`, t.errors.length ? t.errors : '')
  await t.close()
}
process.exit(0)
