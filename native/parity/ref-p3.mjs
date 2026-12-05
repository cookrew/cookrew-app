// P3's references: the shell's sheets, teams, remote, watch, skins and console,
// shot from the renderer on the reference fixture (the same page and the same
// verbs as scripts/site-demo/walk.mjs, on a lane of its own).
//
//   REF_PORT=5403 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9343 --user-data-dir=/tmp/crn-ref-mygo-p3
//   node native/parity/ref-p3.mjs [shot …]     → parity/ref/p3-<shot>.png, parity/out/p3-<shot>-rects.json
//
// REF=<server port> (5403), CDP=<chrome port> (9343). 1180×760, ×1, light.
// A shot patches the page's own api (the same module instance the app holds:
// vite serves one URL per module) before it opens what it draws.
import { writeFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'
import { shots } from './ref-p3-shots.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const repo = path.resolve(here, '../..')
const server = Number(process.env.REF ?? 5403)
const cdp = Number(process.env.CDP ?? 9343)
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
  // The native sheets draw no scrollbar: a Chrome launched without --hide-scrollbars would
  // paint one into the reference (the skin picker drifted to mean 12 that way, 2026-12-04).
  await t.send('Emulation.setScrollbarsHidden', { hidden: true })
  await t.go(`http://127.0.0.1:${server}/${shot.q ?? ''}`)
  await sleep(shot.boot ?? 7000)
  const run = (js) => t.value(`(async () => { const api = (await import(${JSON.stringify(mod('api.ts'))})).cookrew(); const mod = (p) => import(${JSON.stringify(mod(''))} + p); const mount = async (make) => { const pick = (m, k) => m[k] ?? (m.default && m.default[k]); const React = (await import('/@id/react')).default; const createRoot = pick(await import('/@id/react-dom/client'), 'createRoot'); const dom = document.createElement('div'); document.body.appendChild(dom); createRoot(dom).render(await make(React)); }; ${js} })()`)
  const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
  for (const step of shot.steps) {
    const [verb, a, b] = step
    if (verb === 'run') { const v = await run(a); if (v !== undefined) console.log(name, 'run:', JSON.stringify(v).slice(0, 400)) }
    else if (verb === 'click') { if (!(await click(a, b))) throw new Error(`${name}: no ${a} ${b ?? ''}`) }
    else if (verb === 'key') await t.key(a)
    else if (verb === 'wait') await sleep(a)
    await sleep(verb === 'wait' ? 0 : 900)
  }
  await sleep(700)
  await t.shot(ref(`p3-${name}.png`))
  const sel = shot.rects ?? 'dialog, [role=dialog], [role=dialog] *'
  const rects = await t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName, cls: String(e.className).slice(0, 60), text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 80), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor, border: s.border, shadow: s.boxShadow, lh: s.lineHeight, op: s.opacity, radius: s.borderRadius, pad: s.padding, ls: s.letterSpacing, tt: s.textTransform } })`)
  writeFileSync(out(`p3-${name}-rects.json`), JSON.stringify(rects, null, 1))
  console.log('shot', name, t.errors?.length ? t.errors : '')
  await t.close()
}
process.exit(0)
