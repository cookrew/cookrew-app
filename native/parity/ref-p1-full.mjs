// P1's references inside an agent's full view (TerminalOverlay): the
// checkpoint tag CHAT shows while its transcript scrolls (CheckpointTimeline.tsx
// with tagOnly). Shot from the renderer on the fixture, 1180×760, ×1, light.
//
//   REF_PORT=5401 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9341 --user-data-dir=/tmp/crn-ref-mygo-p1
//   node native/parity/ref-p1-full.mjs [cdp 9341] [page 5401] [scene]
//
// Writes parity/ref/p1-<scene>.png and parity/out/p1-<scene>-rects.json.
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9341)
const port = Number(process.argv[3] ?? 5401)
const only = process.argv[4]
const ref = (name) => fileURLToPath(new URL(`./ref/${name}`, import.meta.url))
const out = (name) => fileURLToPath(new URL(`./out/${name}`, import.meta.url))
mkdirSync(fileURLToPath(new URL('./out', import.meta.url)), { recursive: true })
const t = await tab(cdp)
const click = (sel, text) =>
  t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
const rects = (sel) =>
  t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName.toLowerCase(), cls: String(e.className.baseVal ?? e.className), text: (e.childElementCount ? '' : (e.textContent || '')).trim().slice(0, 60), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor, border: s.border, radius: s.borderRadius, shadow: s.boxShadow, pad: s.padding, op: s.opacity } })`)

async function start(h = 760) {
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.size(1180, h, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${port}/`)
  await sleep(8000)
  await click('button[aria-label="agents"]')
  await sleep(1500)
}

// The transcript scrolled to a fraction of its height; the tag lives 1.7s.
const scrollTo = (frac) =>
  t.value(`(() => { const el = document.querySelector('.cr-deck .ctx-transcript'); if (!el) return false; el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * ${frac}); el.dispatchEvent(new Event('scroll')); return [el.scrollTop, el.scrollHeight, el.clientHeight] })()`)

const scenes = {
  // Reviewer's chat at 900 tall: every turn on screen, nothing scrolled (a ruler for the turns' heights).
  chattall: async () => {
    await start(900)
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(2500)
  },
  // Reviewer's chat read from its second turn: T1 at the top of the view, the
  // tag naming it on the rail's T1 fraction. 460 tall, so the scroll reaches it.
  ckpttag: async () => {
    await start(460)
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(2500)
    const at = await t.value(`(() => { const el = document.querySelector('.cr-deck .ctx-transcript'); const b = el && el.querySelectorAll(':scope > .ctx-block')[1]; if (!b) return false; el.scrollTop = b.offsetTop - el.offsetTop; el.dispatchEvent(new Event('scroll')); return [el.scrollTop, el.scrollHeight, el.clientHeight] })()`)
    if (!at) throw new Error('no transcript')
    console.log('scrolled', at)
    await sleep(500)
    // The focused title's marquee (6s alternate) frozen at its start, so the shot is one frame.
    await t.value(`document.getAnimations().filter((a) => a.animationName === 'cr-ckpt-title-marquee').forEach((a) => { a.pause(); a.currentTime = 0 })`)
    await sleep(100)
  }
}

for (const [name, run] of Object.entries(scenes)) {
  if (only && only !== name) continue
  await run()
  await t.shot(ref(`p1-${name}.png`))
  writeFileSync(out(`p1-${name}-rects.json`), JSON.stringify(await rects('.cr-ckpt-rail, .cr-ckpt-rail *, .ctx-transcript, .ctx-transcript > *, .ctx-transcript > * > *, .ctx-chat-agent *'), null, 1))
  console.log('shot p1-' + name + '.png', t.errors.length ? `${t.errors.length} page errors` : '')
  t.errors.length = 0
}
await t.close()
process.exit(0)
