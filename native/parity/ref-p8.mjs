// P8's references: the console's own pages (console-main.tsx · ConsoleShell,
// ConsoleDevicesView, ConsoleDeviceCanvas, ConsolePushItem, NewerBuild), shot
// from ref-fixture/console.html on the scenes of ref-fixture/console-scenes.json
// — the same data app/p8_console_parity_test.go hands the Go side.
//
//   node native/parity/ref-serve.mjs 5408 &
//   Chrome --headless=new --remote-debugging-port=9348 --user-data-dir=/tmp/crn-ref-mygo-p8
//   node native/parity/ref-p8.mjs [scene …]     → parity/ref/p8-<scene>.png, parity/out/p8-<scene>-rects.json
//
// REF=<server port> (5408), CDP=<chrome port> (9348). 1180×760, ×1, light.
import { writeFileSync, readFileSync, realpathSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const server = Number(process.env.REF ?? 5408)
const cdp = Number(process.env.CDP ?? 9348)
const scenes = JSON.parse(readFileSync(path.join(here, 'ref-fixture', 'console-scenes.json'), 'utf8')).scenes
mkdirSync(path.join(here, 'out'), { recursive: true })

// The desktop's devices stop with a way to make a device (DesktopDeviceCreation.tsx): the app's own
// page, signed in (P1's scene), its bridge given cloud sandboxes before the app first reads it.
const data = JSON.parse(readFileSync(path.join(here, 'ref-fixture', 'console-scenes.json'), 'utf8'))
const cloudPatch = (orders) => `globalThis.__refPatch = (api) => {
  const ok = (value) => async () => ({ ok: true, value })
  api.cloudSandboxProviders = ok(${JSON.stringify(data.providers)})
  api.cloudSandboxOrders = ok(${JSON.stringify(orders)})
  api.cloudSandboxOrder = async () => ({ ok: false, why: 'not here' })
  api.cloudSandboxEnd = async () => ({ ok: true, value: null })
}`
const desks = { 'desk-tiles': data.orders, 'desk-door': [] }

const wanted = process.argv.slice(2)
for (const [name, orders] of Object.entries(desks)) {
  if (wanted.length && !wanted.includes(name)) continue
  const t = await tab(cdp)
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: cloudPatch(orders) })
  await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${server}/?scene=signed-in`)
  await sleep(7000)
  await t.value(`document.querySelector('button[aria-label="devices"]')?.click()`)
  // The camera's tween to the stop, done; its faces' ink held still (as ref-p6.mjs).
  await sleep(5000)
  await t.value(`document.getAnimations().forEach((a) => { if (a.animationName === 'ink-blink' || a.animationName === 'ink-lap') { a.pause(); a.currentTime = 0 } })`)
  await sleep(300)
  await t.shot(path.join(here, 'ref', `p8-${name}.png`))
  const rects = await t.value(`[...document.querySelectorAll('.zv-device-extra, .zv-device-extra *, .zv-new-workspace, .zv-sandbox-problem, .zv-machine')].map((e) => { const b = e.getBoundingClientRect(); return { cls: String(e.className?.baseVal ?? e.className).slice(0, 60), text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 40), x: b.x, y: b.y, w: b.width, h: b.height } })`)
  writeFileSync(path.join(here, 'out', `p8-${name}-rects.json`), JSON.stringify(rects, null, 1))
  console.log('shot', name, t.errors?.length ? t.errors : '')
  await t.close()
}
for (const [name, scene] of Object.entries(scenes)) {
  if (wanted.length && !wanted.includes(name)) continue
  const t = await tab(cdp)
  await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${server}/console.html?scene=${name}`)
  await sleep(4000)
  if (scene.sheet) {
    await t.value(`document.querySelector('.zv-new-workspace').click()`)
    await sleep(1500)
  }
  if (scene.menu) {
    await t.value(`document.querySelector('.cd-acct-btn').click()`)
    await sleep(900)
  }
  await t.shot(path.join(here, 'ref', `p8-${name}.png`))
  const rects = await t.value(`[...document.querySelectorAll('#root *, .cd-newer, .cd-newer *, dialog, dialog *')].filter((e) => !e.closest('.zv-machine, .zv-devices')).map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName, cls: String(e.className?.baseVal ?? e.className).slice(0, 60), text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 80), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor, border: s.border, shadow: s.boxShadow, lh: s.lineHeight, radius: s.borderRadius, pad: s.padding, deco: s.textDecorationLine } })`)
  writeFileSync(path.join(here, 'out', `p8-${name}-rects.json`), JSON.stringify(rects, null, 1))
  console.log('shot', name, t.errors?.length ? t.errors : '')
  await t.close()
}
process.exit(0)
