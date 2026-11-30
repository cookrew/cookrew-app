// Dump the reference renderer's boxes and computed styles at one rest stop,
// so the MyGo views place and paint the same things (parity spec, not a guess).
//
//   node native/parity/oracle/layout-dump.mjs <stop> > native/parity/spec/<stop>.json
//   stop: devices | workspaces | agents | artifacts | card
//
// Needs scripts/site-demo/serve.mjs (:5397) and a headless Chrome on :9334
// with its own profile, as scripts/site-demo/README.md says. 1180×760, ×1, light.
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const stop = process.argv[2] ?? 'workspaces'
const steps = {
  devices: [['button[aria-label="devices"]']],
  workspaces: [['button[aria-label="workspaces"]']],
  agents: [['button[aria-label="workspaces"]'], ['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop']],
  artifacts: [['button[aria-label="workspaces"]'], ['.zv-door.items', 'Release Room']],
  card: [['button[aria-label="workspaces"]'], ['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop'], ['.zv-av[aria-label^="Reviewer"]']],
  confirm: [['button[aria-label="workspaces"]'], ['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop'], ['.zv-av[aria-label^="Reviewer"]'], ['.zv-del[aria-label^="Remove Reviewer"]']],
  chat: [['button[aria-label="workspaces"]'], ['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop'], ['.zv-av[aria-label^="Reviewer"]'], ['button[aria-label="Open Reviewer in full"]']],
  itemnote: [['button[aria-label="workspaces"]'], ['.zv-door.items', 'Release Room'], ['[aria-label="note: release-checklist"]']],
  itembrowser: [['button[aria-label="workspaces"]'], ['.zv-door.items', 'Release Room'], ['[aria-label="browser: Release notes"]']],
  full: [['button[aria-label="workspaces"]'], ['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop'], ['.zv-av[aria-label^="Reviewer"]'], ['button[aria-label="Open Reviewer in full"]']]
}[stop]
const t = await tab()
await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go('http://127.0.0.1:5397/')
await sleep(8000)
for (const [sel, text] of steps) {
  await t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); el && el.click() })()`)
  await sleep(2500)
}
const dump = await t.value(`(() => {
  const keep = ['font-family','font-size','font-weight','font-style','line-height','letter-spacing','text-transform','color','background-color','background-image','border-radius','border-top','box-shadow','opacity','padding','transform']
  const root = getComputedStyle(document.documentElement)
  const vars = {}
  for (const sheet of document.styleSheets) { try { for (const r of sheet.cssRules) if (r.style) for (const p of r.style) if (p.startsWith('--')) vars[p] = root.getPropertyValue(p).trim() } catch {} }
  const out = []
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1 || r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || +cs.opacity === 0) continue
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()
    const style = {}
    for (const k of keep) style[k] = cs.getPropertyValue(k)
    out.push({ tag: el.tagName.toLowerCase(), cls: typeof el.className === 'string' ? el.className : el.getAttribute('class'), label: el.getAttribute('aria-label'), text: own.slice(0, 80), box: [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10), style })
  }
  return { vars, elements: out }
})()`)
process.stdout.write(JSON.stringify(dump, null, 1) + '\n')
await t.close()
process.exit(0)
