// P5's references: the routing sheets (agents, Magpie, launch settings with the
// account's computers) and the first run's own screens (the tool check, the
// own-endpoint rows, the Setup line's live screen), shot from the renderer on
// the reference fixture, 1180 wide, ×1, light, as the other references.
//
//   REF_PORT=5404 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9344 --user-data-dir=/tmp/crn-ref-mygo-p5
//   node native/parity/ref-p5.mjs [shot …]      → parity/ref/p5-<shot>.png, parity/out/p5-<shot>-rects.json
//
// REF=<server port> (5404), CDP=<chrome port> (9344).
import { writeFileSync, realpathSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'
import { shots } from './ref-p5-shots.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const repo = path.resolve(here, '../..')
const server = Number(process.env.REF ?? 5404)
const cdp = Number(process.env.CDP ?? 9344)
const ref = (name) => path.join(here, 'ref', name)
const out = (name) => path.join(here, 'out', name)
mkdirSync(path.join(here, 'out'), { recursive: true })
const mod = (rel) => `/@fs${repo}/src/renderer/src/${rel}`

const wanted = process.argv.slice(2)
for (const [name, shot] of Object.entries(shots)) {
  if (wanted.length && !wanted.includes(name)) continue
  const t = await tab(cdp)
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  // A shot that needs the bridge changed before the app reads it (ref-fixture/main.ts · __refPatch).
  if (shot.early) await t.send('Page.addScriptToEvaluateOnNewDocument', { source: shot.early })
  await t.size(shot.w ?? 1180, shot.h ?? 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${server}/${shot.q ?? ''}`)
  await sleep(shot.boot ?? 7500)
  const run = (js) => t.value(`(async () => { const api = (await import(${JSON.stringify(mod('api.ts'))})).cookrew(); const mod = (p) => import(${JSON.stringify(mod(''))} + p); ${js} })()`)
  const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
  for (const step of shot.steps) {
    const [verb, a, b] = step
    if (verb === 'run') { const v = await run(a); if (v !== undefined) console.log(name, 'run:', JSON.stringify(v).slice(0, 300)) }
    else if (verb === 'click') { if (!(await click(a, b))) throw new Error(`${name}: no ${a} ${b ?? ''}`) }
    else if (verb === 'point') {
      // A real pointer press at the element's centre (P1): some presses read pointer events, not click().
      const at = await t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(a)})].find((e) => ${b ? `(e.innerText || e.getAttribute('aria-label') || '').includes(${JSON.stringify(b)})` : 'true'}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
      if (!at) throw new Error(`${name}: no ${a} ${b ?? ''}`)
      await t.clickAt(at[0], at[1])
    }
    else if (verb === 'hold-drag') {
      // Press on the element's left part and move dx in small steps, holding (P1): a drag caught mid-way.
      const at = await t.value(`(() => { const el = document.querySelector(${JSON.stringify(a)}); if (!el) return null; const r = el.getBoundingClientRect(); return [r.left + Math.min(200, r.width / 3), r.top + r.height / 2] })()`)
      if (!at) throw new Error(`${name}: no ${a}`)
      await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] })
      await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at[0], y: at[1], button: 'left', buttons: 1, clickCount: 1 })
      for (let i = 1; i <= 20; i++) {
        await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0] + (b * i) / 20, y: at[1], button: 'left', buttons: 1 })
        await sleep(16)
      }
    }
    else if (verb === 'key') await t.key(a)
    else if (verb === 'wait') await sleep(a)
    else if (verb === 'scroll') {
      await t.value(`(() => { const el = document.querySelector(${JSON.stringify(a)}); if (!el) return false; el.scrollTop = ${Number(b) || 0}; return true })()`)
    }
    if (verb !== 'wait') await sleep(400)
  }
  await sleep(700)
  await t.shot(ref(`p5-${name}.png`))
  const sel = shot.rects ?? 'dialog, [role=dialog], [role=dialog] *'
  const rects = await t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName, cls: String(e.className).slice(0, 72), text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 80), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor, border: s.border, shadow: s.boxShadow, lh: s.lineHeight, op: s.opacity, radius: s.borderRadius, pad: s.padding, ls: s.letterSpacing, tt: s.textTransform } })`)
  writeFileSync(out(`p5-${name}-rects.json`), JSON.stringify(rects, null, 1))
  console.log('shot', name, t.errors?.length ? t.errors : '')
  await t.close()
}
process.exit(0)
