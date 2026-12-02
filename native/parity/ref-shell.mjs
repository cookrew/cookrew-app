// The shell's references (M16): the More menu open over the devices stop, and
// the workspace wall, shot from the renderer on the reference fixture.
//
//   node native/parity/ref-serve.mjs &           (:5397)
//   Chrome --headless=new --remote-debugging-port=<port> --user-data-dir=<tmp>
//   node native/parity/ref-shell.mjs [port] [page]→ parity/ref/d-more.png, d-wall.png, parity/out/shell-rects.json
//
// 1180×760, ×1, light, as the other references.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const port = Number(process.argv[2] ?? 9334)
const page = Number(process.argv[3] ?? 5397) // the fixture server's port (P1 runs its own)
const ref = (name) => fileURLToPath(new URL(`./ref/${name}`, import.meta.url))
const out = (name) => fileURLToPath(new URL(`./out/${name}`, import.meta.url))
const t = await tab(port)
await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go(`http://127.0.0.1:${page}/`)
await sleep(8000)
const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
const rects = (sel) => t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { text: (e.innerText || e.getAttribute('aria-label') || '').slice(0, 80), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor, border: s.border, transform: s.transform } })`)
const dump = {}
await click('button[aria-label="devices"]')
await sleep(1500)
if (!(await click('.cr-more-btn'))) throw new Error('no More button')
await sleep(800)
await t.shot(ref('d-more.png'))
dump.more = await rects('.cr-more-menu, .cr-more-status, .cr-more-status *, .cr-more-item, .cr-more-item *, .cr-more-row, .cr-more-row *')
dump.header = await rects('.cr-header, .cr-header *')
await click('.cr-more-item', 'Workspaces')
await sleep(1500)
await t.shot(ref('d-wall.png'))
dump.wall = await rects('.cr-wsw, .cr-wsw-screen, .cr-wsw-bezel, .cr-wsw-label *, .cr-wsw-actions button, .cr-wsw-hud, .cr-wsw-stamp, .cr-wsw-blank')
writeFileSync(out('shell-rects.json'), JSON.stringify(dump, null, 1))
console.log('shot d-more.png, d-wall.png;', t.errors?.length ?? 0, 'page errors')
await t.close()
process.exit(0)
