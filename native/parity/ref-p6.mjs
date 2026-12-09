// The P6 references: the zoom bar's groups (zoom/BarGroups.tsx) at the
// agents and artifacts stops on the desktop, and the navigator on a phone
// (zoom/ZoomView.tsx narrow: devices, workspaces, crew) with a browser in full
// (MobileBrowserFrame.tsx), as scripts/site-demo/shoot-all.sh walks the phone.
// Shot from the renderer on the fixture (ref-serve.mjs): the desktop at
// 1180×760 ×1, the phone at 390×844 ×1 with touch, light.
//
//   node native/parity/ref-serve.mjs 5407 &
//   Chrome --headless=new --remote-debugging-port=9347 --user-data-dir=/tmp/crn-ref-mygo-p6
//   node native/parity/ref-p6.mjs [cdp port] [server port] [scene]
//
// Writes parity/ref/p6-<scene>.png and parity/out/p6-rects.json.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9347)
const port = Number(process.argv[3] ?? 5407)
const only = process.argv[4]
const ref = (name) => fileURLToPath(new URL(`./ref/${name}`, import.meta.url))
const out = (name) => fileURLToPath(new URL(`./out/${name}`, import.meta.url))
mkdirSync(fileURLToPath(new URL('./out', import.meta.url)), { recursive: true })
const t = await tab(cdp)
const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
const rects = (sel) => t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.getClientRects().length).map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { cls: String(e.className?.baseVal ?? e.className ?? ''), tag: e.tagName, text: (e.innerText || e.getAttribute('aria-label') || '').slice(0, 60).replace(/\\n/g, ' '), x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10, font: s.font, color: s.color, bg: s.backgroundColor, op: s.opacity, tf: s.transform, radius: s.borderRadius, shadow: s.boxShadow, border: s.border } })`)

// Every scene starts as a fresh install, as walk.mjs does.
async function start(phone, early) {
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  // A patch to the bridge before the app reads it (ref-fixture/main.ts · __refPatch); every scene sets its own.
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.__refPatch = ${early ?? 'undefined'}` })
  if (phone) await t.size(390, 844, { mobile: true, dsf: 1, scheme: 'light' })
  else await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${port}/`)
  await sleep(8000)
}
const dump = existsSync(out('p6-rects.json')) ? JSON.parse(readFileSync(out('p6-rects.json'), 'utf8')) : {}
const STREAMS = '(api) => { api.interactiveBrowserEnabled = () => Promise.resolve(true) }'
const BAR = '.zv-controls, .zv-controls > *, .zv-stops > button, .zv-stops > button *, .zv-groups, .zv-groups *, .zv-face-slot *'
const scenes = {
  // The bar at the agents stop: AGENTS lit, its faces stacked (bar-inbox.ts).
  'bar-agents': [false, async () => {
    await click('button[aria-label="agents"]')
    await sleep(1500)
    dump['bar-agents'] = await rects(BAR)
  }],
  // The bar at the artifacts stop: ARTIFACTS lit.
  'bar-items': [false, async () => {
    await click('button[aria-label="agents"]')
    await sleep(1200)
    await click('.zv-group.items .zv-group-stop')
    await sleep(1500)
    dump['bar-items'] = await rects(BAR)
  }],
  // The phone: every machine (shoot-all.sh · p-devices).
  'phone-devices': [true, async () => {
    await click('button[aria-label="devices"]')
    await sleep(3000)
    dump['phone-devices'] = await rects('.zv-root *')
  }],
  'phone-workspaces': [true, async () => {
    await click('button[aria-label="workspaces"]')
    await sleep(2000)
    dump['phone-workspaces'] = await rects('.zv-root *')
  }],
  // The crew on a phone (p-crew): Release Room, its agents.
  'phone-crew': [true, async () => {
    await click('button[aria-label="workspaces"]')
    await sleep(1500)
    await click('.zv-door.agents', 'Release Room')
    await sleep(1500)
    await click('.zv-group.agents .zv-group-stop')
    await sleep(2000)
    dump['phone-crew'] = await rects('.zv-root *, .cr-header, .cr-header *')
  }],
  // The artifacts on a phone.
  'phone-items': [true, async () => {
    await click('.zv-group.items .zv-group-stop')
    await sleep(2000)
    dump['phone-items'] = await rects('.zv-root *')
  }],
  // An agent in full on a phone (FullView.tsx, full-views.css @media 700): Reviewer's chat across the
  // sheet, and Checker's sheet with its artifacts as a row under the body.
  'phone-full': [true, async () => {
    await click('.zv-group.agents .zv-group-stop')
    await sleep(2000)
    await click('.zv-av', 'Reviewer')
    await sleep(1500)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(2500)
    dump['phone-full'] = await rects('.zv-fullview, .zv-fullview *, .cr-prompt, .cr-prompt *, .cr-deck-pips, .cr-deck-pips *')
  }],
  'phone-full-arts': [true, async () => {
    await click('.zv-group.agents .zv-group-stop')
    await sleep(2000)
    await click('.zv-av', 'Checker')
    await sleep(1500)
    await click('button[aria-label="Open Checker in full"]')
    await sleep(2500)
    dump['phone-full-arts'] = await rects('.zv-fullview, .zv-fullview *, .cr-prompt, .cr-prompt *, .cr-deck-pips, .cr-deck-pips *')
  }],
  // A browser in full on a phone: the frame over its page (MobileBrowserFrame, the thumb fallback).
  'phone-browser': [true, async () => {
    await click('.zv-group.items .zv-group-stop')
    await sleep(1500)
    await click('.zv-ip .zv-who, .zv-ip', 'Release notes')
    await sleep(3000)
    dump['phone-browser'] = await rects('[class*=browser], [class*=browser] *, .cr-deck-pips, .cr-deck-pips *')
  }],
  // The page in full drawn by MobileBrowserFrame: the bridge says pages stream (BrowserLayer.tsx ·
  // useInteractiveBrowserCapability → headless-stream). The demo has no stream to give it, so the
  // frame stands on its own surface: no picture yet, its status, its button.
  'frame': [false, async () => {
    await click('button[aria-label="agents"]')
    await sleep(1200)
    await click('.zv-group.items .zv-group-stop')
    await sleep(1500)
    await click('.zv-ip .zv-who, .zv-ip', 'Release notes')
    await sleep(4000)
    dump.frame = await rects('.browser-frame, .browser-frame *, .browser-header, .browser-header *')
  }, STREAMS],
  'phone-frame': [true, async () => {
    await click('.zv-group.items .zv-group-stop')
    await sleep(1500)
    await click('.zv-ip .zv-who, .zv-ip', 'Release notes')
    await sleep(4000)
    dump['phone-frame'] = await rects('.cr-deck, .cr-deck *, .browser-header, .browser-header *, .zv-controls, .zv-controls *, .cr-deck-pips, .cr-deck-pips *, .cr-dock, .cr-dock *')
  }, STREAMS],
}

for (const [name, [phone, run, early]] of Object.entries(scenes)) {
  if (only && only !== name) continue
  await start(phone, early)
  await run()
  await sleep(800)
  // The faces that move (zoom.css · ink-blink, ink-lap) held at their first frame: the
  // tests draw theirs at the same instant (p6State.faceAt), not wherever the clock was.
  await t.value(`document.getAnimations().forEach((a) => { if (a.animationName === 'ink-blink' || a.animationName === 'ink-lap') { a.pause(); a.currentTime = 0 } })`)
  await sleep(100)
  await t.shot(ref(`p6-${name}.png`))
  const errs = t.errors.length
  t.errors.length = 0
  console.log('shot p6-' + name + '.png', errs ? `${errs} page errors` : '')
}
writeFileSync(out('p6-rects.json'), JSON.stringify(dump, null, 1))
await t.close()
process.exit(0)
