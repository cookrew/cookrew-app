// The P2 references: the full view (chat, log), the prompt's states (a new
// agent, the who picker, the model list), an agent's sheet with its
// artifacts, and the item views. Shot from the renderer on the fixture
// (ref-serve.mjs), 1180×760, ×1, light, as the other references.
//
//   node native/parity/ref-serve.mjs 5402 &
//   Chrome --headless=new --remote-debugging-port=9342 --user-data-dir=/tmp/crn-ref-mygo-p2
//   node native/parity/ref-p2.mjs [cdp port] [server port]
//
// Writes parity/ref/p2-<scene>.png and parity/out/p2-rects.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const cdp = Number(process.argv[2] ?? 9342)
const port = Number(process.argv[3] ?? 5402)
const ref = (name) => fileURLToPath(new URL(`./ref/${name}`, import.meta.url))
const out = (name) => fileURLToPath(new URL(`./out/${name}`, import.meta.url))
mkdirSync(fileURLToPath(new URL('./out', import.meta.url)), { recursive: true })
const t = await tab(cdp)
const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
const clickNth = (sel, n) => t.value(`(() => { const el = document.querySelectorAll(${JSON.stringify(sel)})[${n}]; if (!el) return false; el.click(); return true })()`)
const rects = (sel) => t.value(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { cls: String(e.className?.baseVal ?? e.className ?? ''), tag: e.tagName, text: (e.innerText || e.getAttribute('aria-label') || '').slice(0, 60).replace(/\\n/g, ' '), x: b.x, y: b.y, w: b.width, h: b.height, font: s.font, color: s.color, bg: s.backgroundColor } })`)

// Every scene starts as a fresh install, as walk.mjs does.
async function start(patch) {
  // Fresh localStorage on EVERY scene, not once per tab: the renderer keeps the transcript look
  // (cookrew.transcript-look) and other choices there, and a scene that switched the look left every
  // later scene in it (attach shot live, its reference showing the terminal where chat belongs).
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.clear() } catch {}" })
  // A scene that needs the bridge changed before the app reads it (ref-fixture/main.ts · __refPatch).
  // EVERY scene registers one, null included: the scripts accumulate on the tab and run in the order
  // they were added, so the last one wins — leaving a patched scene's script in place would leak its
  // patch into every scene after it (shot in one run: served's session line turned up in clip).
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.__refPatch = ${patch ?? 'null'}` })
  await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${port}/`)
  await sleep(8000)
  await click('button[aria-label="agents"]')
  await sleep(1500)
}
const dump = {}
const only = process.argv[4]
const scenes = {
  // The prompt with nobody in it: ＋ harness, the model it would start on, the tools.
  newagent: async () => {
    await click('.pf-face')
    await sleep(1000)
    dump.newagent = await rects('.cr-prompt, .cr-prompt *')
  },
  // The who picker over an agent's prompt (a new agent's chip chooses a harness, not a who).
  who: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('.pf-chip-who')
    await sleep(1000)
    dump.who = await rects('.cr-prompt, .cr-prompt *')
  },
  // The who picker with the newer harnesses, whose rows wear their vendors' own marks (HarnessGlyph).
  wholog: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('.pf-chip-who')
    await sleep(1500)
    dump.wholog = await rects('.pf-who, .pf-who *')
  },
  // An agent in full, ⋯ open: the agent's own block of the menu (TerminalOverlay · zoomSlots.menu).
  fullmore: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('button[aria-label="More"]')
    await sleep(900)
    dump.fullmore = await rects('.cr-more, .cr-more *, [role="menu"], [role="menu"] *')
    console.log(await t.value(`(() => { const m = document.querySelector('.cr-more-menu'); const cs = getComputedStyle(m); const rows = [...m.querySelectorAll('.cr-more-item, .cr-more-row, .cr-more-status, .cr-more-group')].map((e) => { const c = e.cloneNode(true); c.style.width = 'max-content'; c.style.position = 'absolute'; document.body.appendChild(c); const w = c.getBoundingClientRect().width; c.remove(); return [Math.round(w * 10) / 10, (e.innerText || '').slice(0, 28)] }).sort((a, b) => b[0] - a[0]).slice(0, 4); return JSON.stringify({ w: cs.width, min: cs.minWidth, max: cs.maxWidth, rows }) })()`))
  },
  // An agent in full in its live look: the terminal itself (TerminalOverlay · popout-terminal).
  live: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('.cr-look-toggle')
    await sleep(600)
    await click('.cr-look-toggle')
    await sleep(2500)
    dump.live = await rects('.popout-main, .popout-main *, .cr-look-toggle')
  },
  // An agent with no conversation in full (TerminalOverlay · chat-empty): Notes.
  empty: async () => {
    await click('.zv-av', 'Notes')
    await sleep(1000)
    await click('button[aria-label="Open Notes in full"]')
    await sleep(2500)
    dump.empty = await rects('.popout-main, .popout-main *')
  },
  // A placed orch card's session line (TerminalOverlay · popout-session): Reviewer served from a team.
  served: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(2500)
    dump.served = await rects('.popout-session, .popout-session *, .popout-main')
  },
  // A translation asked for on the demo bridge, which has no translator: the strip says why
  // (TerminalOverlay · popout-translation failed), over the transcript.
  trfail: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('button[aria-label="More"]')
    await sleep(800)
    await click('.cr-zoom-translate .cr-btn')
    await sleep(600)
    const items = await t.value(`[...document.querySelectorAll('.cr-translate-item')].map((e) => e.innerText.replace(/\\n/g, ' ')).slice(0, 4)`)
    console.log('items', JSON.stringify(items))
    await click('.cr-translate-item:not(.original)')
    await sleep(1500)
    await click('button[aria-label="More"]') // ⋯ stays open over the strip until it is put away (Esc would leave the view)
    await sleep(600)
    dump.trfail = await rects('.popout-translation, .popout-translation *')
  },
  // The tray's paste with nothing on the clipboard: the overlay says so under the head for 1.6s
  // (TerminalOverlay · popout-clip-note).
  clip: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('.cr-look-toggle')
    await sleep(500)
    await click('.cr-look-toggle')
    await sleep(2000)
    await t.value(`(() => { navigator.clipboard.readText = async () => ''; return true })()`)
    // VoiceBar fires its keys on the gesture's pointer-up: a real pointer, not a DOM click.
    const at = await t.value(`(() => { const el = [...document.querySelectorAll('button[aria-label="Paste from the clipboard"]')].find((e) => e.getBoundingClientRect().width > 0); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    if (!at) throw new Error('no paste key')
    console.log('paste key at', JSON.stringify(at))
    await t.clickAt(at[0], at[1])
    await sleep(300)
    console.log('note', await t.value(`document.querySelector('.popout-clip-note')?.innerText ?? null`))
    dump.clip = await rects('.popout-clip-note, .popout-main')
  },
  // A file dragged over an agent in full (TerminalOverlay · attach-drop-hint): a dragenter carrying a File.
  drop: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(2000)
    await t.value(`(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' })); const el = document.querySelector('.lod-overlay'); el.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt })); return true })()`)
    await sleep(400)
    dump.drop = await rects('.attach-drop-hint, .attach-drop-hint *, .lod-overlay')
  },
  // An agent that cannot start, in full (TerminalOverlay · chat-failure → zoom/AgentFailure): Checker.
  failure: async () => {
    await click('.zv-av', 'Checker')
    await sleep(1000)
    await click('button[aria-label="Open Checker in full"]')
    await sleep(2500)
    dump.failure = await rects('.chat-failure, .chat-failure *')
  },
  // The workspaces stop with Release notes' still in its tile (zoom/WorkspaceTileShot · dm-page shot).
  tileshot: async () => {
    await click('button[aria-label="workspaces"]')
    await sleep(6500) // the stop's tween, and a snapshot tick (App · BROWSER_SNAPSHOT_MS) after the tile claims it
    await t.value(`document.getAnimations().forEach((a) => { if (a.animationName === 'ink-blink' || a.animationName === 'ink-lap') { a.pause(); a.currentTime = 0 } })`)
    dump.tileshot = await rects('.dm-page.shot, .dm-page.shot *')
  },
  // The model list the new agent's tune opens (prompt/NewAgentTune.tsx).
  tune: async () => {
    await click('.pf-face')
    await sleep(800)
    await click('.cr-prompt-tune')
    await sleep(1200)
    dump.tune = await rects('.cr-prompt, .cr-prompt *')
  },
  // The wait choice box over the prompt: the Planner's card open, its menu standing over the box.
  wait: async () => {
    await click('.zv-av', 'Planner')
    await sleep(1000)
    await click('button[aria-label="Open Planner in full"]')
    await sleep(1500)
    dump.wait = await rects('.cr-prompt, .cr-prompt *, .wc-box, .wc-box *')
  },
  // The words leaving as a toast over the box (SentToast): sent to Reviewer from its full view, held still
  // (reduced motion: the toast is simply there for its moment).
  sent: async () => {
    await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await t.click('.cr-prompt input')
    await t.send('Input.insertText', { text: 'ship it' })
    await sleep(300)
    await t.click('.cr-prompt button[aria-label="Send"]')
    await sleep(500)
    dump.sent = await rects('.cr-prompt-sent, .cr-prompt-sent *')
  },
  // The folded face's hover tip (FaceTip): the pointer resting on the face.
  facetip: async () => {
    const at = await t.value(`(() => { const el = document.querySelector('.pf-face'); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0] - 6, y: at[1] })
    await sleep(200)
    await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] })
    await sleep(700)
    dump.facetip = await rects('.pf-tip, .pf-tip *, .pf-face, .pf-face *')
  },
  // A note no agent has used, in full: it rides the words as a #ref chip (ItemRefChip).
  itemref: async () => {
    await click('button[aria-label="artifacts"]')
    await sleep(2000)
    const at = await t.value(`(() => { const el = [...document.querySelectorAll('.zv-th.note')].find((e) => (e.innerText || '').includes('release-checklist')); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    if (!at) throw new Error('no release-checklist thumb')
    await t.clickAt(at[0], at[1])
    await sleep(2500)
    await t.click('.pf-face') // the box opens from its face in the corner
    await sleep(1200)
    dump.itemref = await rects('.cr-prompt, .cr-prompt *')
  },
  // An agent's card with its browsers and notes as side tabs (AttachTabs): Checker's.
  tabs: async () => {
    await click('.zv-av', 'Checker')
    await sleep(1500)
    dump.tabs = await rects('.attach-tabs, .attach-tabs *, .popout-side, .zv-card, .zv-card *')
  },
  // An agent in full: the chat (as d-chat.png) and the log look.
  full: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    dump.full = await rects('.cr-deck, .cr-deck *, .cr-prompt, .cr-prompt *')
  },
  log: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('.cr-look-toggle')
    await sleep(1500)
    dump.log = await rects('.cr-deck, .cr-deck *')
  },
  // Checker's sheet: no conversation, its three artifacts in a column.
  arts: async () => {
    await click('.zv-av', 'Reviewer')
    await sleep(1000)
    await click('button[aria-label="Open Reviewer in full"]')
    await sleep(1500)
    await click('.cr-deck-pip', 'Checker')
    await sleep(1500)
    dump.arts = await rects('.cr-deck, .cr-deck *')
  },
  // The page with two tabs, its strip open from the pill (BrowserLayer · browser-tabs-pill, browser-tabstrip).
  btabs: async () => {
    await click('button[aria-label="artifacts"]')
    await sleep(2000)
    const at = await t.value(`(() => { const el = [...document.querySelectorAll('.zv-th.browser')].find((e) => (e.innerText || '').includes('notes.example')); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    if (!at) throw new Error('no Release notes thumb')
    await t.clickAt(at[0], at[1])
    await sleep(2500)
    // The strip is open from the start (BrowserLayer · useState(true)): the pill is not pressed.
    dump.btabs = await rects('.browser-lod .popout-header, .browser-lod .popout-header *, .browser-tabstrip, .browser-tabstrip *')
  },
  // The page's address being edited: a press on its plate (BrowserLayer · browser-address).
  baddr: async () => {
    await click('button[aria-label="artifacts"]')
    await sleep(2000)
    const at = await t.value(`(() => { const el = [...document.querySelectorAll('.zv-th.browser')].find((e) => (e.innerText || '').includes('notes.example')); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    await t.clickAt(at[0], at[1])
    await sleep(2500)
    await t.click('.browser-lod .browser-idplate')
    await sleep(800)
    dump.baddr = await rects('.browser-lod .popout-header, .browser-lod .popout-header *')
  },
  // The page in full: the artifacts stop, a real pointer on Release notes' thumb (d-item-browser.png's view).
  itembrowser: async () => {
    await click('button[aria-label="artifacts"]')
    await sleep(2000)
    const at = await t.value(`(() => { const el = [...document.querySelectorAll('.zv-th.browser')].find((e) => (e.innerText || '').includes('notes.example')); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    if (!at) throw new Error('no Release notes thumb')
    await t.clickAt(at[0], at[1])
    await sleep(2500)
    dump.itembrowser = await rects('.cr-deck, .cr-deck *, .browser-lod, .browser-lod *')
  },
  // An artifact opened from an agent's sheet (AttachPanel): Reviewer's chat, its note under it.
  attach: async () => {
    await click('.zv-av', 'Planner')
    await sleep(1000)
    await click('button[aria-label="Open Planner in full"]')
    await sleep(1500)
    const at = await t.value(`(() => { const el = document.querySelector('.zv-fv-art'); if (!el) return null; const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })()`)
    if (!at) throw new Error('no artifact thumb')
    await t.clickAt(at[0], at[1])
    await sleep(1800)
    dump.attach = await rects('.popout-main, .attach-panel, .attach-panel *, .zv-fv-art.on')
  },
  // The note and the page in full (d-item-note.png, d-item-browser.png keep their own names).
  item: async () => {
    await click('.zv-av', 'Notes')
    await sleep(1000)
    await click('button[aria-label="Open Notes in full"]')
    await sleep(1500)
    dump.item = await rects('.cr-deck, .cr-deck *')
  },
}

// Bridge patches by scene (the presets the who picker lists).
const patches = {
  // A page's still for the tile (ref-fixture/p2-tile-still.png: release-notes.html, rr-browser's own page,
  // shot by Chrome at 1280×800): the bridge's snapshot of rr-browser.
  // rr-browser last on the board, so the deck (its nodes newest first) holds it in front.
  tileshot: `(api) => { api.getWorkspace().then((ws) => { const i = ws.nodes.findIndex((x) => x.id === 'rr-browser'); ws.nodes.push(...ws.nodes.splice(i, 1)) }); api.browserSnapshot = async (id) => (id === 'rr-browser' ? 'data:image/png;base64,${readFileSync(fileURLToPath(new URL('./ref-fixture/p2-tile-still.png', import.meta.url))).toString('base64')}' : null) }`,
  // Checker cannot start (parity/ref-fixture/p4-failure.json, as ref-p4.mjs · cardfailure).
  failure: `(api) => {
    const failure = ${readFileSync(fileURLToPath(new URL('./ref-fixture/p4-failure.json', import.meta.url)), 'utf8').trim()}
    const list = api.listAgents
    api.listAgents = async (...a) => (await list(...a)).map((x) => (x.id === 'rr-checker' ? { ...x, failure, active: false } : x))
    api.trustCardFolder = async () => ({ outcome: 'trusted', failure: null })
  }`,
  // Reviewer is a session bought at admission from @release-crew (shared/model.ts · servedSession).
  served: `(api) => { api.getWorkspace().then((ws) => { const n = ws.nodes.find((x) => x.id === 'rr-reviewer'); n.servedSession = { slug: 'release-crew', openedAt: 1795638240000, paid: { price: '2.00', asset: 'USDC' } } }) }`,
  // Release notes holds a second tab, the changelog (its first stays in front).
  btabs: `(api) => { api.getWorkspace().then((ws) => { const n = ws.nodes.find((x) => x.id === 'rr-browser'); n.tabs = [{ id: 'rr-browser-tab-0', url: n.url, title: '' }, { id: 'rr-browser-tab-1', url: 'http://notes.example/changelog.html', title: 'Changelog' }]; n.activeTabId = 'rr-browser-tab-0' }) }`,
  // Nobody has used the note: its cable to Planner is cut before the app reads the board.
  itemref: `(api) => { api.getWorkspace().then((ws) => { ws.connections = ws.connections.filter((c) => c.a !== 'rr-note' && c.b !== 'rr-note') }) }`,
  wholog: `(api) => { api.listPresets = () => Promise.resolve([{ name: 'Antigravity CLI', command: 'agy' }, { name: 'Devin', command: 'devin' }, { name: 'DeepSeek Harness', command: 'dsh' }, { name: 'Alma', command: 'alma' }, { name: 'Shell', command: '' }]) }`
}
for (const [name, run] of Object.entries(scenes)) {
  if (only && only !== name) continue
  await start(patches[name])
  await run()
  await sleep(800)
  await t.shot(ref(`p2-${name}.png`))
  const errs = t.errors.length
  t.errors.length = 0
  console.log('shot p2-' + name + '.png', errs ? `${errs} page errors` : '')
}
writeFileSync(out('p2-rects.json'), JSON.stringify(dump, null, 1))
await t.close()
process.exit(0)
