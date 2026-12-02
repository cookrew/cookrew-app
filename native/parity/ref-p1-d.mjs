// The whole-frame references (d-<stop>.png) the stop, full-view, chat, item and
// confirm parity tests read — reshot from the renderer on the reference fixture
// (P1). The walks are oracle/layout-dump.mjs's, which these pictures were first
// shot along (the full view's look toggle as ref-p2.mjs · live presses it).
//
//   REF_PORT=5401 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9341 --user-data-dir=/tmp/crn-ref-mygo-p1
//   node native/parity/ref-p1-d.mjs [cdp] [page] [stop …]  → parity/ref/d-<stop>.png
//
// 1180×760, ×1, light.
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9341)
const page = Number(process.argv[3] ?? 5401)
const only = process.argv.slice(4)
const ref = (name) => fileURLToPath(new URL(`./ref/${name}`, import.meta.url))

const toAgents = [['button[aria-label="workspaces"]'], ['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop']]
const toCard = [...toAgents, ['.zv-av[aria-label^="Reviewer"]']]
const toItems = [['button[aria-label="workspaces"]'], ['.zv-door.items', 'Release Room']]
const stops = {
  devices: [['button[aria-label="devices"]']],
  workspaces: [['button[aria-label="workspaces"]']],
  agents: toAgents,
  artifacts: toItems,
  card: toCard,
  confirm: [...toCard, ['.zv-del[aria-label^="Remove Reviewer"]']],
  chat: [...toCard, ['button[aria-label="Open Reviewer in full"]']],
  // The live look (chat → log → live), its pane empty: the fixture has no terminal behind it.
  full: [...toCard, ['button[aria-label="Open Reviewer in full"]'], ['.cr-look-toggle'], ['.cr-look-toggle']],
  'item-note': [...toItems, ['[aria-label="note: release-checklist"]']],
  'item-browser': [...toItems, ['[aria-label="browser: Release notes"]']]
}

for (const [name, steps] of Object.entries(stops)) {
  if (only.length && !only.includes(name)) continue
  const t = await tab(cdp)
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${page}/`)
  await sleep(8000)
  for (const [sel, text] of steps) {
    const ok = await t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); el && el.click(); return !!el })()`)
    if (!ok) throw new Error(`${name}: no ${sel} ${text ?? ''}`)
    await sleep(2500)
  }
  await sleep(700)
  await t.shot(ref(`d-${name}.png`))
  console.log('shot', name, t.errors?.length ? t.errors : '')
  await t.close()
}
process.exit(0)
