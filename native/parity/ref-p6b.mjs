// P6's second set: the sheets an artifact opens in (artifact/ArtifactSheet.tsx,
// artifact/FilesSheet.tsx), mounted on the reference page in the states a
// test can hold still, at the agents stop, on a desk (1180×760) and a phone
// (390×844), ×1, light.
//
//   node native/parity/ref-serve.mjs 5407 &
//   Chrome --headless=new --remote-debugging-port=9347 --user-data-dir=/tmp/crn-ref-mygo-p6
//   node native/parity/ref-p6b.mjs [cdp] [server] [scene]
//
// Writes parity/ref/p6-<scene>.png and parity/out/p6b-rects.json.
import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'
import { roomOf } from './ref-p7-shots.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const repo = path.resolve(here, '../..')
const cdp = Number(process.argv[2] ?? 9347)
const port = Number(process.argv[3] ?? 5407)
const only = process.argv[4]
const ref = (name) => path.join(here, 'ref', name)
const out = (name) => path.join(here, 'out', name)
mkdirSync(path.join(here, 'out'), { recursive: true })
const RECTS = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { cls: String(e.className?.baseVal ?? e.className ?? '').slice(0, 50), tag: e.tagName, text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 60), x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), font: s.font.slice(0, 50), color: s.color, bg: s.backgroundColor, border: s.borderTopWidth + ' ' + s.borderTopColor, radius: s.borderRadius, pad: s.padding } })`

// A part mounted over the page: the renderer's own module and React.
const MOUNT = (rel, make) => `(async () => {
  const pick = (m, k) => m[k] ?? (m.default && m.default[k])
  const React = (await import('/@id/react')).default
  const createRoot = pick(await import('/@id/react-dom/client'), 'createRoot')
  const mod = await import(${JSON.stringify('/@fs' + repo + '/' + rel)})
  const dom = document.createElement('div')
  document.body.appendChild(dom)
  createRoot(dom).render((${make})(React, mod))
  return 'mounted'
})()`

const SHEET = 'src/renderer/src/artifact/ArtifactSheet.tsx'
const view = (state, back = false) => `(React, mod) => React.createElement(mod.ArtifactSheetView, { title: 'build-log.zip', state: ${JSON.stringify(state)}, onClose: () => {}, onSave: () => {}${back ? ', onBack: () => {}' : ''} })`
const ready = (show, extra = {}) => ({ phase: 'ready', payload: { kind: 'file' }, show, objectUrl: 'blob:http://x/1', saveName: 'build-log.zip', saved: false, ...extra })
const FILES = 'src/renderer/src/artifact/FilesSheet.tsx'
const FOLDER = { kind: 'folder', root: { path: '/Users/me/Projects', name: 'Projects' }, folders: ['cookrew', 'docs'] }
const ENTRIES = [
  { name: 'release-notes.md', kind: 'file', size: 1200, mtimeMs: 0 },
  { name: 'assets', kind: 'dir', size: 0, mtimeMs: 0 },
  { name: 'agent.sock', kind: 'other', size: 0, mtimeMs: 0 },
  { name: 'build-log.zip', kind: 'file', size: 9000, mtimeMs: 0 },
]
const files = (location, state) => [FILES, `(React, mod) => React.createElement(mod.FilesSheetView, { location: ${JSON.stringify(location)}, state: ${JSON.stringify(state)}, onBack: () => {}, onClose: () => {}, onOpen: () => {}, onRetry: () => {} })`]
// The cables both sides draw: from, to, hot (parity/p6-cables in TestP6Cables).
const CABLES = [[40, 60, 200, 60, false], [60, 160, 560, 220, false], [80, 320, 300, 260, true], [400, 40, 560, 120, false]]
const scenes = {
  'art-loading': [false, view({ phase: 'loading' })],
  'art-save': [false, view(ready({ as: 'save-only' }))],
  'art-saved': [false, view(ready({ as: 'save-only' }, { saved: true }))],
  'art-link': [false, view({ ...ready({ as: 'link', url: 'https://notes.example/release-notes.html' }), payload: { kind: 'link' }, objectUrl: null })],
  'art-back': [false, view({ phase: 'failed', why: 'This could not be fetched from the computer. Try again in a moment.' }, true)],
  'art-save-phone': [true, view(ready({ as: 'save-only' }))],
  // The full view's body (21,129 938×524 in the Go picture) while its agent is not on the loaded canvas.
  'stage-wait': [false, ['src/renderer/src/stage/StageTerminal.tsx', `(React, mod) => React.createElement('div', { style: { position: 'fixed', left: '21px', top: '129px', width: '938px', height: '524px', background: 'rgb(251, 248, 241)', borderRadius: '12px', overflow: 'hidden', zIndex: 9999 } }, React.createElement(mod.StageTerminal, { local: null, item: null, onBack: () => {} }))`]],
  // A live screen's shape (WorkspaceMapView in a .cr-wsw-glass 400×260 at 200,200), from parity/p6-map-nodes.json.
  'wall-map': [false, ['src/renderer/src/WorkspaceMapView.tsx', `(React, mod) => React.createElement('div', { className: 'cr-wsw-glass', style: { position: 'fixed', inset: 'auto', left: '200px', top: '200px', width: '400px', height: '260px', zIndex: 9999 } }, React.createElement(mod.WorkspaceMapView, { map: globalThis.__p6map }))`]],
  // Cables (CableEdge, which no canvas mounts any more) on a 600×400 paper at 100,100: see CABLES.
  'cables': [false, ['src/renderer/src/CableEdge.tsx', `(React, mod) => React.createElement('svg', { width: 600, height: 400, style: { position: 'fixed', left: '100px', top: '100px', zIndex: 9999, background: 'rgb(244, 239, 228)' } }, ...${JSON.stringify(CABLES)}.map((c, i) => React.createElement(mod.CableEdge, { key: i, id: 'c' + i, sourceX: c[0], sourceY: c[1], targetX: c[2], targetY: c[3], selected: c[4], data: {} })))`]],
  // Inside another machine (MachineGuestView, as ZoomView mounts it) from the devices stop: its page asked for, and failed.
  'guest-opening': [false, ['guest', 'opening']],
  'guest-failed': [false, ['guest', 'failed']],
  'guest-opening-phone': [true, ['guest', 'opening']],
  'guest-open': [false, ['guest', 'open']],
  'guest-open-agents': [false, ['guest', 'open-agents']],
  'guest-share': [false, ['guest', 'share']],
  'files-roots': [false, files({ kind: 'roots' }, { phase: 'roots', roots: [{ path: '/Users/me/Projects', name: 'Projects' }, { path: '/Users/me/Downloads', name: 'Downloads' }] })],
  'files-folder': [false, files(FOLDER, { phase: 'folder', entries: ENTRIES, truncated: true })],
  'files-empty': [false, files(FOLDER, { phase: 'folder', entries: [], truncated: false })],
  'files-failed': [false, files({ kind: 'roots' }, { phase: 'failed', why: 'The folders could not be loaded from the computer.' })],
  'files-folder-phone': [true, files(FOLDER, { phase: 'folder', entries: ENTRIES, truncated: true })],
}

const t = await tab(cdp)
const dump = existsSync(out('p6b-rects.json')) ? JSON.parse(readFileSync(out('p6b-rects.json'), 'utf8')) : {}
for (const [name, [phone, make]] of Object.entries(scenes)) {
  if (only && only !== name) continue
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: 'globalThis.__refPatch = undefined' })
  if (phone) await t.size(390, 844, { mobile: true, dsf: 1, scheme: 'light' })
  else await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.go(`http://127.0.0.1:${port}/`)
  await sleep(8000)
  await t.value(`(() => { const el = document.querySelector('button[aria-label="agents"]'); if (el) el.click(); return true })()`)
  await sleep(1500)
  await t.value(`document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 0 })`)
  const [rel, mk] = Array.isArray(make) ? make : [SHEET, make]
  if (rel === 'guest') {
    // The app's own store (the URL Vite served it at), entered as the devices stop's frame does.
    await t.value(`(() => { const el = document.querySelector('button[aria-label="devices"]'); if (el) el.click(); return true })()`)
    await sleep(1500)
    console.log(name, await t.value(`(async () => {
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((u) => /zoom\\/remote-machine-store\\.ts/.test(u))
      const m = await import(url)
      m.remotePlace.enter({ id: '0b1d2c3e-4f50-4a61-8b72-9c83d4e5f601', name: 'Build Box', os: null })
      await new Promise((r) => setTimeout(r, 300))
      const v = document.querySelector('.mg-view')
      ${mk === 'failed' ? "v.dispatchEvent(Object.assign(new Event('did-fail-load'), { errorCode: -105, isMainFrame: true }))" : ''}
      return url ? 'entered' : 'no store'
    })()`))
    await sleep(800)
    // 'open' and 'open-agents' are a page that answered (dom-ready); 'opening' is one still asked for, which
    // stands as its note and no page: startsWith('open') took 'opening' for a loaded page (P1's re-shoot).
    const loaded = mk === 'open' || mk === 'open-agents' || mk === 'share'
    if (loaded) {
      // OPEN: the guest's page is the app booted as that machine's console page with its title
      // line hidden (guest-wiring.ts, guest.css · body.cr-guest). Chrome has no <webview>, so the page
      // stands in an iframe where the webview is, the same app on the same fixture, on its stop; the
      // webview's dom-ready is what opens the view (MachineGuestView · onReady).
      const stop = mk === 'open-agents' ? 'agents' : 'workspaces'
      console.log(name, await t.value(`(async () => {
        const v = document.querySelector('.mg-view')
        v.dispatchEvent(new Event('dom-ready'))
        const f = document.createElement('iframe')
        f.className = 'mg-guest-stand-in'
        f.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;z-index:1'
        // Its storage its own, as the guest's in-memory partition is (MACHINE_GUEST_PARTITION): the
        // window's (and its session's "inside another machine") is let go of before the page boots.
        localStorage.clear()
        sessionStorage.clear()
        f.src = location.origin + '/'
        document.querySelector('.mg-stage').appendChild(f)
        await new Promise((r) => f.addEventListener('load', r, { once: true }))
        await new Promise((r) => setTimeout(r, 8000))
        const d = f.contentDocument
        d.body.classList.add('cr-guest')
        d.querySelector('button[aria-label="${stop}"]')?.click()
        await new Promise((r) => setTimeout(r, 1500))
        ${mk === 'open-agents' ? `const url = performance.getEntriesByType('resource').map((e) => e.name).find((u) => /zoom\\/remote-machine-store\\.ts/.test(u))
        ;(await import(url)).remotePlace.heard({ kind: 'route', workspace: 'Release Room', agent: null })` : ''}
        await new Promise((r) => setTimeout(r, 500))
        // A one-off entry (a face fading in on the new stop) is taken to its end; a loop is held at its first frame.
        for (const doc of [document, d]) doc.getAnimations().forEach((a) => {
          if (Number.isFinite(a.effect?.getComputedTiming?.().endTime)) a.finish()
          else { a.pause(); a.currentTime = 0 }
        })
        return 'open on ${stop}'
      })()`))
      await sleep(600)
    }
    if (mk === 'share') {
      // The iframe stands in for Electron's webview. Deliver the message the
      // guest's SHARE button sends, then let MachineGuestView open its own sheet.
      await t.value(`(async () => {
        const url = performance.getEntriesByType('resource').map((e) => e.name).find((u) => /\\/src\\/renderer\\/src\\/api\\.ts/.test(u))
        const api = (await import(url)).cookrew()
        api.chatRoom = async (deviceId) => ({ ok: true, value: { room: { ...(${roomOf}), deviceId }, messages: [] } })
        api.chatCollab = async () => ({ ok: true, value: { consent: false, hosted: 'not_hosted', on: false } })
        api.chatCards = async () => ({ ok: true, value: { workspace: 'Ops', cards: [] } })
        document.querySelector('.mg-view').dispatchEvent(Object.assign(new Event('ipc-message'), {
          channel: 'machine-guest', args: [{ kind: 'share' }]
        }))
      })()`)
      await sleep(700)
      if (!await t.value(`document.querySelector('.cr-room-sheet')?.textContent.includes('SHARE THIS ROOM') && !!document.querySelector('.cr-room-collab-warning')`)) {
        throw new Error('guest SHARE did not open the owner sheet')
      }
    }
    if (!loaded) await t.value(`document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 0 })`)
    await t.shot(ref(`p6-${name}.png`))
    dump[name] = await t.value(RECTS('.mg-stage, .mg-stage *, .cr-route, .cr-route *, .cr-room-sheet, .cr-room-sheet *'))
    continue
  }
  if (name === 'wall-map') {
    const nodes = readFileSync(path.join(here, 'p6-map-nodes.json'), 'utf8')
    await t.value(`Promise.all([import(${JSON.stringify('/@fs' + repo + '/src/shared/workspace-map.ts')}), import(${JSON.stringify('/@fs' + repo + '/src/renderer/src/workspace-wall.css')})]).then(([m]) => { globalThis.__p6map = m.workspaceMap({ nodes: ${nodes} }); return 'map' })`)
  }
  // A part whose styles its parent brings (StageTerminal's are StageView's stage.css).
  if (rel.includes('/stage/')) await t.value(`import(${JSON.stringify('/@fs' + repo + '/src/renderer/src/stage/stage.css')}).then(() => 'css')`)
  console.log(name, await t.value(MOUNT(rel, mk)))
  await sleep(800)
  await t.shot(ref(`p6-${name}.png`))
  dump[name] = await t.value(RECTS('.cr-artifact-sheet, .cr-artifact-sheet *, .cr-stage-term, .cr-stage-term *, .cr-wsw-glass, .cr-wsw-glass *, .cable-edge path'))
  t.errors.length = 0
}
writeFileSync(out('p6b-rects.json'), JSON.stringify(dump, null, 1))
await t.close()
process.exit(0)
