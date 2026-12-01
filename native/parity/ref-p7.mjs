// P7's references: the app's composition root and the board (RosterPanel and
// the team bits under it), shot from the renderer on the reference fixture.
//
//   node native/parity/ref-serve.mjs 5406 &
//   Chrome --headless=new --remote-debugging-port=9346 --user-data-dir=/tmp/crn-ref-mygo-p7
//   REF=5406 CDP=9346 node native/parity/ref-p7.mjs [shot …]  → parity/ref/p7-<shot>.png, parity/out/p7-<shot>-rects.json
//
// 1180×760, ×1, light. Shots and their data live in ref-p7-shots.mjs; the
// parity tests (native/app/p7_*_parity_test.go) hand the Go side the same data.
import { writeFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'
import { shots } from './ref-p7-shots.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const repo = path.resolve(here, '../..')
const server = Number(process.env.REF ?? 5406)
const cdp = Number(process.env.CDP ?? 9346)
const ref = (name) => path.join(here, 'ref', name)
const out = (name) => path.join(here, 'out', name)
const mod = (rel) => `/@fs${repo}/src/renderer/src/${rel}`

const wanted = process.argv.slice(2)
for (const [name, shot] of Object.entries(shots)) {
  if (wanted.length && !wanted.includes(name)) continue
  const t = await tab(cdp)
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  if (shot.early) await t.send('Page.addScriptToEvaluateOnNewDocument', { source: shot.early })
  await t.size(shot.w ?? 1180, shot.h ?? 760, { mobile: !!shot.mobile, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${server}/${shot.q ?? ''}`)
  await sleep(shot.boot ?? 7000)
  const run = (js) => t.value(`(async () => { const api = (await import(${JSON.stringify(mod('api.ts'))})).cookrew(); const mod = (p) => import(${JSON.stringify(mod(''))} + p); ${js} })()`)
  const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
  for (const step of shot.steps) {
    const [verb, a, b] = step
    if (verb === 'run') { const v = await run(a); if (v !== undefined) console.log(name, 'run:', JSON.stringify(v).slice(0, 400)) }
    else if (verb === 'click') { if (!(await click(a, b))) throw new Error(`${name}: no ${a} ${b ?? ''}`) }
    else if (verb === 'key') await t.key(a)
    else if (verb === 'type') await t.send('Input.insertText', { text: a })
    else if (verb === 'wait') await sleep(a)
    await sleep(verb === 'wait' ? 0 : 900)
  }
  await sleep(700)
  await t.shot(ref(`p7-${name}.png`))
  const sel = shot.rects ?? 'dialog, [role=dialog], [role=dialog] *'
  const rects = await t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName, cls: String(e.className?.baseVal ?? e.className).slice(0, 60), text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 80), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor, border: s.border, bt: s.borderTop, br: s.borderRight, bb: s.borderBottom, bl: s.borderLeft, shadow: s.boxShadow, lh: s.lineHeight, op: s.opacity, radius: s.borderRadius, pad: s.padding, ls: s.letterSpacing, tt: s.textTransform } })`)
  writeFileSync(out(`p7-${name}-rects.json`), JSON.stringify(rects, null, 1))
  console.log('shot', name, t.errors?.length ? t.errors : '')
  await t.close()
}
process.exit(0)
