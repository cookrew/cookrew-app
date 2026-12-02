// P4's references: the nodes/ parts below the canopy — a roster row's ink
// avatar and its turn block (nodes/AgentAvatar.tsx, nodes/TurnView.tsx), a
// browser card's chrome and its "open in your browser" (nodes/BrowserNode.tsx,
// nodes/OpenExternal.tsx), and the sealed slot (nodes/SecretSlot.tsx), which
// the renderer mounts only inside the retired canvas card, so it is mounted
// here on a page of its own.
//
//   REF_PORT=5405 node native/parity/ref-serve.mjs &
//   Chrome --headless=new --remote-debugging-port=9345 --user-data-dir=/tmp/crn-ref-mygo-p4
//   node native/parity/ref-p4.mjs [scene …]
//
// Writes parity/ref/p4-<scene>.png and parity/out/p4-<scene>-rects.json.
import { mkdirSync, writeFileSync } from 'node:fs'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const repo = path.resolve(here, '../..')
const server = Number(process.env.REF ?? 5405)
const cdp = Number(process.env.CDP ?? 9345)
const ref = (name) => path.join(here, 'ref', name)
const out = (name) => path.join(here, 'out', name)
mkdirSync(path.join(here, 'out'), { recursive: true })

// What a shot of the rects reads: a box, its type and its colours.
const RECTS = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName, cls: String(e.className?.baseVal ?? e.className ?? '').slice(0, 60), text: (e.childElementCount ? '' : (e.textContent || '')).slice(0, 90), x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), font: s.fontSize + ' ' + s.fontWeight + ' ' + s.fontFamily.split(',')[0], lh: s.lineHeight, color: s.color, bg: s.backgroundColor, border: s.borderTopWidth + ' ' + s.borderLeftWidth + ' ' + s.borderBottomWidth, pad: s.padding, gap: s.gap, radius: s.borderRadius, tt: s.textTransform, ls: s.letterSpacing, op: s.opacity, shadow: s.boxShadow, ws: s.whiteSpace } })`

// A part mounted on a page of its own: the renderer's own module, the same
// React (and, for the card, the same @xyflow/react) the app is holding.
const MOUNT = (rel, make, box = '') => `
  const pick = (m, k) => m[k] ?? (m.default && m.default[k])
  const React = (await import('/@id/react')).default
  const createRoot = pick(await import('/@id/react-dom/client'), 'createRoot')
  const mod = await import(${JSON.stringify('/@fs' + repo + '/' + rel)})
  const xyUrl = performance.getEntriesByType('resource').map((e) => e.name).find((u) => /xyflow_react\\.js/.test(u))
  const flow = xyUrl ? await import(xyUrl) : null
  const dom = document.createElement('div')
  dom.style.cssText = ${JSON.stringify('position:fixed;left:60px;top:210px;z-index:9999;')} + ${JSON.stringify(box)}
  document.body.appendChild(dom)
  createRoot(dom).render((${make})(React, mod, flow))
  return 'mounted'`

async function open(t, early, size = [1180, 760], page = '/') {
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.__refPatch = ${early ?? 'undefined'}` })
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.size(size[0], size[1], { mobile: false, dsf: 1, scheme: 'light' })
  // Faces at rest: a working agent's lap turns and a waiting one's mark
  // blinks, and a shot of either is a shot of a random frame (zoom.css stops
  // both under reduce, which is the state the native drawing is in).
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
  // Not every blinking thing honours reduced motion (a pulsing dot does not), and
  // a shot of a blink is a shot of a random frame: stop them all, so every part
  // is drawn in its lit state.
  await t.send('Page.addScriptToEvaluateOnNewDocument', {
    source: "addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { animation: none !important; transition: none !important }'; document.head.appendChild(s) })"
  })
  await t.go(`http://127.0.0.1:${server}${page}`)
  await sleep(8000)
}

import { readFileSync } from 'node:fs'
const iconSrc = readFileSync(path.join(repo, 'src/renderer/src/icons.tsx'), 'utf8')
const iconUnion = iconSrc.slice(iconSrc.indexOf('export type CrIconName'), iconSrc.indexOf('\n\n', iconSrc.indexOf('export type CrIconName')))
const ICON_NAMES = [...iconUnion.matchAll(/\|\s*'([a-z-]+)'/g)].map((m) => m[1])

const browserCard = {
  id: 'rr-release-notes',
  kind: 'browser',
  name: 'Release notes',
  url: 'https://notes.example/release-notes.html',
  x: 0,
  y: 0,
  width: 320,
  height: 220,
  tabs: []
}

// The bar's item card for one artifact an agent changed after boot.
function itemCardScene(type, id, name) {
  return {
    // The bridge's event stream fans out to every listener, and the page can
    // speak on it (__p4Emit): an agent's change to the note after boot is what
    // puts the note in the bar (hitl-artifacts.ts · artifactInbox, past the cutoff).
    early: "(api) => { const cbs = []; api.queryEvents = () => Promise.resolve([]); api.onEvent = (cb) => { cbs.push(cb); return () => { const i = cbs.indexOf(cb); if (i >= 0) cbs.splice(i, 1) } }; globalThis.__p4Emit = (e) => cbs.forEach((cb) => cb(e)) }",
    run: async (t) => {
      await t.value(`globalThis.__p4Emit({ type: '${type}', entityId: '${id}', entityName: '${name}', workspaceId: 'x', workspaceName: 'Release Room', actor: 'agent', timestamp: Date.now() + 5000 })`)
      await sleep(1200)
      const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
      if (!(await click('button[aria-label="agents"]'))) throw new Error('no agents stop')
      await sleep(1500)
      const faces = await t.value(`[...document.querySelectorAll('.zv-gf.item')].filter((e) => e.getClientRects().length).map((e) => e.getAttribute('aria-label') || e.title || '')`)
      console.log('item faces', JSON.stringify(faces))
      if (!(await click('.zv-gf.item'))) throw new Error('no item face')
      await sleep(1500)
      const box = await t.value(`(() => { const e = document.querySelector('.zv-bar-card'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      if (!box) throw new Error('no item card')
      return { rects: await t.value(RECTS('.zv-bar-card, .zv-bar-card *')), box }
    }
  }
}

// Another machine's agent picked on the devices stop, that machine answering with file.
function remotePickScene(file, size) {
  return {
    size,
    early: `(api) => { const cards = ${readFileSync(path.join(here, 'ref-fixture', file), 'utf8')}; api.callMachine = (id, method, route) => Promise.resolve(/cards/.test(route) ? { status: 200, body: cards } : { status: 200, body: {} }) }`,
    run: async (t) => {
      const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && ${text ? `(e.textContent || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
      if (!(await click('button[aria-label="devices"]'))) throw new Error('no devices stop')
      await sleep(2500)
      const faces = await t.value(`[...document.querySelectorAll('[aria-label*="Builder"]')].filter((e) => e.getClientRects().length).map((e) => e.tagName + ' ' + String(e.className?.baseVal ?? e.className).slice(0, 40) + ' | ' + e.getAttribute('aria-label'))`)
      console.log('builder faces', JSON.stringify(faces))
      if (!(await click('[aria-label*="Builder"]'))) throw new Error('no Builder face')
      await sleep(2500)
      const box = await t.value(`(() => { const e = document.querySelector('.zv-pick-remote'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      console.log('card', JSON.stringify(box), 'scale', await t.value(`getComputedStyle(document.querySelector('.zv-pick-remote')).transform`), 'face', await t.value(`(() => { const e = [...document.querySelectorAll('[aria-label*="Builder"]')].find((e) => e.getClientRects().length && e.classList.contains('da-face')); if (!e) return null; const b = e.getBoundingClientRect(); return JSON.stringify([b.x, b.y, b.width, b.height]) })()`))
      if (!box) throw new Error('no remote card')
      return { rects: await t.value(RECTS('.zv-pick-remote, .zv-pick-remote *')), box }
    }
  }
}

// The bar's agent card (zoom/BarCards.tsx): who's face in the bar at the
// artifacts stop, tapped — Checker replied (BarAgentCard), Planner waits (BarWaitCard).
// The crew's card at the agents stop (zoom/AgentCard.tsx): who's face tapped on
// the shelf, the card standing over it; early changes what the app reads first.
function crewCardScene(who, spot, early) {
  return {
    early,
    run: async (t) => {
      const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && !e.closest('.zv-stops') && (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(text)})); if (!el) return false; el.click(); return true })()`)
      if (!(await t.value(`(() => { const b = document.querySelector('button[aria-label="agents"]'); if (!b) return false; b.click(); return true })()`))) throw new Error('no agents stop')
      await sleep(1500)
      const labels = await t.value(`JSON.stringify([...document.querySelectorAll('[aria-label]')].filter((e) => e.getClientRects().length && !e.closest('.zv-stops')).map((e) => e.getAttribute('aria-label')).filter((l) => l.startsWith(${JSON.stringify(who)})))`)
      console.log('labels', labels)
      // The face on the stage, where the agents stop stands it (1180×760: Checker at 590, 441).
      const at = spot
      console.log('face at', JSON.stringify(at), await t.value(`(() => { const e = document.elementFromPoint(${spot[0]}, ${spot[1]}); const b = e && e.closest('button,[aria-label]'); const r = b && b.getBoundingClientRect(); return JSON.stringify([b && b.getAttribute('aria-label'), b && (b.className.baseVal ?? b.className), r && [r.x, r.y, r.width, r.height]]) })()`))
      // Pressed without a pointer over it: the painter raises a hovered face (zoom-frame.ts · the
      // fold), and the card would stand off the raised one — the native crew has no fold yet.
      await t.value(`document.elementFromPoint(${spot[0]}, ${spot[1]}).closest('button,[aria-label]').click()`)
      await sleep(1500)
      const box = await t.value(`(() => { const e = [...document.querySelectorAll('.zv-card, .cr-pet-card')].find((e) => e.getClientRects().length && (e.textContent || '').includes(${JSON.stringify(who)})); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, cls: e.className } })()`)
      console.log('card', JSON.stringify(box))
      return { rects: await t.value(RECTS('.ag-latest, .ag-latest *, .zv-card, .zv-card *, .zv-tot, .zv-tot *')), box: box ?? { x: 0, y: 0, width: 1180, height: 760 } }
    }
  }
}

function barAgentScene(who, early) {
  return {
    early,
    run: async (t) => {
      const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && ${text ? `(e.getAttribute('aria-label') || e.textContent || '').startsWith(${JSON.stringify(text)})` : 'true'}); if (!el) return false; el.click(); return true })()`)
      if (!(await click('button[aria-label="agents"]'))) throw new Error('no agents stop')
      await sleep(1200)
      if (!(await click('.zv-group.items .zv-group-stop'))) throw new Error('no artifacts stop')
      await sleep(1500)
      if (!(await click('.zv-gf.agent', who + ','))) throw new Error('no ' + who + ' face')
      await sleep(1500)
      const box = await t.value(`(() => { const e = document.querySelector('.zv-bar-card'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      const face = await t.value(`(() => { const e = [...document.querySelectorAll('.zv-gf.agent')].find((e) => (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(who + ',')})); const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height] })()`)
      console.log('card', JSON.stringify(box), 'face', JSON.stringify(face))
      if (!box) throw new Error('no bar card')
      return { rects: await t.value(RECTS('.zv-bar-card, .zv-bar-card *')), box }
    }
  }
}

// Dev 0.6.109's pairing door (new-thing/DesktopDeviceCreation.tsx): the app signed in (P1's scene), its
// bridge ordering cloud sandboxes (ref-p8.mjs's providers) and pairing a watch, so the New device dialog is
// there; ⋯ → Apple Watch… opens it on the watch (HeaderMore.tsx). The dialog's box is the shot's.
const p4Scenes = JSON.parse(readFileSync(path.join(here, 'ref-fixture', 'console-scenes.json'), 'utf8'))
const newDeviceEarly = `(api) => {
  const ok = (value) => async () => ({ ok: true, value })
  api.cloudSandboxProviders = ok(${JSON.stringify(p4Scenes.providers)})
  api.cloudSandboxOrders = ok([])
  api.cloudSandboxOrder = async () => ({ ok: false, why: 'not here' })
  api.cloudSandboxEnd = async () => ({ ok: true, value: null })
  api.watchState = async () => ({ paired: false, pending: null, account: 'password', sealed: true, claims: 0, platform: 'darwin' })
  api.watchCode = async () => ({ code: '482915', expiresAt: Date.now() + 300000, claims: 0, bases: [] })
}`
async function newDeviceBox(t) {
  const box = await t.value(`(() => { const e = document.querySelector('.cr-new-device-dialog'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
  if (!box) throw new Error('no New device dialog')
  const chosen = await t.value(`[...document.querySelectorAll('.cr-new-device-dialog [aria-pressed="true"], .cr-new-device-dialog .on, .cr-new-device-dialog [aria-checked="true"]')].map((e) => e.textContent.trim().slice(0, 30))`)
  console.log('dialog', JSON.stringify(box), 'chosen', JSON.stringify(chosen))
  return { rects: await t.value(RECTS('.cr-new-device-dialog, .cr-new-device-dialog *')), box }
}

const scenes = {
  // room-chat/RoomLines.tsx in a card's CHAT (dev 0.6.109): the nesting the app draws it in
  // (MemberRoomView.tsx: .lod-overlay.cr-room-view-chat > .popout-main.look-chat.look-records >
  // .ctx-transcript > .ctx-block), a guest's line, the owner's, and the agent's answer.
  roomlines: {
    run: async (t) => {
      const lines = [
        { id: 1, at: 1796000000000, author: { username: 'mira', role: 'guest' }, text: 'The deploy is green — notes are in the ops folder.' },
        { id: 2, at: 1796000060000, author: { username: 'drej', role: 'owner' }, text: 'Thanks. @agent draft the release note from it.' },
        { id: 3, at: 1796000120000, author: { username: 'agent', role: 'agent' }, text: 'Drafted it as **v1.4 — ops** in the ops folder; two lines need your eyes.' }
      ]
      const r = await t.value(`(async () => {
        const pick = (m, k) => m[k] ?? (m.default && m.default[k])
        const React = (await import('/@id/react')).default
        const createRoot = pick(await import('/@id/react-dom/client'), 'createRoot')
        const mod = await import(${JSON.stringify('/@fs' + repo + '/src/renderer/src/room-chat/RoomLines.tsx')})
        const host = document.createElement('div')
        host.className = 'lod-overlay cr-room-view-chat'
        host.style.cssText = 'position:fixed;left:40px;top:40px;z-index:9999;width:560px;height:400px;background:var(--cream-hi)'
        host.innerHTML = '<div class="popout-main look-chat look-records"><div class="ctx-transcript"><div class="ctx-block"></div></div></div>'
        document.body.append(host)
        const root = document.getElementById('root')
        if (root) root.style.visibility = 'hidden'
        createRoot(host.querySelector('.ctx-block')).render(React.createElement(mod.RoomLines, { lines: ${JSON.stringify(lines)} }))
        return 'mounted'
      })().catch((e) => 'ERR ' + String(e).slice(0, 300))`)
      if (r !== 'mounted') throw new Error(r)
      await sleep(1200)
      const box = await t.value(`(() => { const e = document.querySelector('.cr-room-view-chat'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      if (!box) throw new Error('no mount')
      return { rects: await t.value(RECTS('.cr-room-view-chat, .cr-room-view-chat *')), box }
    }
  },
  // zoom/TranscriptRow.tsx on dev 0.6.109 (Room UX v5), mounted as itself: a turn of a shared card's chat —
  // the room tag over its prompt (@mira asked), the room's lines said while it was the newest. P4's wiring of
  // room-chat/RoomLines into the row; shot as a component, as the browser card's chrome is (card).
  roomrow: {
    run: async (t) => {
      const block = {
        id: 'r1', index: 7, prompt: 'Ship the release notes for 1.4 and check the anchors.', reply: 'Done: twelve links, none broken.',
        activity: [], startedAt: 1764590000000, endedAt: 1764590060000
      }
      const room = {
        facts: { tag: '@mira asked', trigger: null, fromRoom: true },
        lines: [
          { id: 41, at: 1764590001000, author: { username: 'mira', role: 'member' }, text: 'Looks right — thanks!' },
          { id: 42, at: 1764590002000, author: { username: 'drej', role: 'owner' }, text: 'Ship it.' }
        ]
      }
      const r = await t.value(`(async () => { ${MOUNT('src/renderer/src/TranscriptRow.tsx', `(React, mod) => React.createElement('div', { style: { width: '640px', background: 'var(--cream, #f7f3ea)' } }, React.createElement(mod.TranscriptRow, { id: 7, block: ${JSON.stringify(block)}, active: false, placeholderHeight: 120, titleMode: 'title', translated: null, terminalId: null, last: true, room: ${JSON.stringify(room)} }))`, 'width:640px')} })().catch((e) => 'ERR ' + String(e).slice(0, 300))`)
      if (r !== 'mounted') throw new Error(r)
      await sleep(1200)
      const box = await t.value(`(() => { const e = document.querySelector('.ctx-block'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      if (!box) throw new Error('no row')
      return { rects: await t.value(RECTS('.ctx-block, .ctx-block *')), box }
    }
  },
  // HeaderMore.tsx (dev 0.6.109): ⋯ → Apple Watch… opens New device on the watch.
  morewatch: {
    page: '/?scene=signed-in',
    early: newDeviceEarly,
    run: async (t) => {
      const click = (sel, text) => t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && (e.getAttribute('aria-label') || e.textContent || '').includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true })()`)
      if (!(await click('button', 'More'))) throw new Error('no More')
      await sleep(900)
      if (!(await click('button, [role=menuitem]', 'Apple Watch'))) throw new Error('no Apple Watch row: ' + (await t.value(`[...document.querySelectorAll('.cr-more-item')].map((e) => e.textContent.trim()).join(' | ')`)))
      await sleep(1500)
      return newDeviceBox(t)
    }
  },
  baragent: barAgentScene('Checker'),
  barwait: barAgentScene('Planner'),
  baraway: barAgentScene('Editor'),
  // zoom/TurnRefused.tsx: Checker's last reply is the model service refusing the turn
  // (shared/turn-failure.ts · FAILED_RE), so its card says what that means.
  // zoom/AgentFailure.tsx: Checker cannot start — its folder is one Cookrew will not trust
  // alone (parity/ref-fixture/p4-failure.json, the entry's failure), Trust this folder under it.
  cardfailure: crewCardScene('Checker', [590, 441], `(api) => {
    const failure = ${readFileSync(path.join(here, 'ref-fixture', 'p4-failure.json'), 'utf8').trim()}
    const list = api.listAgents
    api.listAgents = async (...a) => (await list(...a)).map((x) => (x.id === 'rr-checker' ? { ...x, failure, active: false } : x))
    api.trustCardFolder = async () => ({ outcome: 'trusted', failure: null })
  }`),
  // zoom/page-parts.tsx · Page: Planner's card at the agents stop carries a note's sheet
  // among its pages (and waits, so its words are in full).
  cardpages: crewCardScene('Planner', [590, 267]),
  cardrefused: crewCardScene('Checker', [590, 441], `(api) => {
    const list = api.listActivity
    api.listActivity = async (...a) => (await list(...a)).map((x) => x.terminalId === 'rr-checker'
      ? { ...x, phase: 'replied', reply: 'API Error: 400 {"error":{"message":"prompt is too long: 212034 tokens > 200000 maximum"}}', lines: [] }
      : x)
  }`),
  // Another machine's agent, picked on the devices stop (zoom/RemotePickCard.tsx):
  // that machine answers with parity/ref-fixture/p4-remote-cards.json (Builder,
  // working, one page), the same answer the Go test's machine gives.
  remotepick: remotePickScene('p4-remote-cards.json'),
  remotewait: remotePickScene('p4-remote-cards-wait.json'),
  // zoom/DevicesPickCard.tsx · cardStopScale: a window too short for the desk's 1.4.
  remotesmall: remotePickScene('p4-remote-cards.json', [1000, 440]),

  // The bar's item card (zoom/BarCards.tsx · BarItemCard → pets/ItemPets.tsx ·
  // ItemCard): the first item face in the bar, tapped at the agents stop.
  itemcard: itemCardScene('note.updated', 'rr-note', 'release-checklist'),
  itemcardbrowser: itemCardScene('browser.navigated', 'rr-browser', 'Release notes'),

  // Every CrIcon (icons.tsx) at the sizes the CSS gives it, ink on card:
  // a 40×40 cell each, 25 to a row, two rows per size (11, 14, 16, 34).
  icons: {
    run: async (t) => {
      const r = await t.value(`(async () => {
        const pick = (m, k) => m[k] ?? (m.default && m.default[k])
        const React = (await import('/@id/react')).default
        const createRoot = pick(await import('/@id/react-dom/client'), 'createRoot')
        const mod = await import(${JSON.stringify('/@fs' + repo + '/src/renderer/src/icons.tsx')})
        const names = ${JSON.stringify(ICON_NAMES)}
        const sizes = [11, 14, 16, 34]
        const css = document.createElement('style')
        css.textContent = sizes.map((s) => '.p4i-' + s + ' .cr-icon{width:' + s + 'px;height:' + s + 'px;vertical-align:0;display:block}').join('')
        document.head.appendChild(css)
        const dom = document.createElement('div')
        dom.style.cssText = 'position:fixed;left:0;top:0;width:1000px;height:320px;z-index:9999;background:#fbf8f1;color:#1d1a16'
        document.body.appendChild(dom)
        const kids = []
        sizes.forEach((s, si) => names.forEach((n, i) => {
          const off = Math.floor((40 - s) / 2)
          const x = (i % 25) * 40 + off, y = (si * 2 + Math.floor(i / 25)) * 40 + off
          kids.push(React.createElement('span', { key: s + n, className: 'p4i-' + s, style: { position: 'absolute', left: x + 'px', top: y + 'px', width: s + 'px', height: s + 'px' } }, React.createElement(mod.CrIcon, { name: n })))
        }))
        createRoot(dom).render(React.createElement(React.Fragment, null, kids))
        return 'mounted'
      })().catch((e) => 'ERR ' + String(e).slice(0, 300))`)
      if (r !== 'mounted') throw new Error(r)
      await sleep(800)
      return { rects: [], clip: { x: 0, y: 0, width: 1000, height: 320 } }
    }
  },
  // The roster (a row's avatar and turn block), opened from the header's search.
  board: {
    run: async (t) => {
      await t.click('.cr-board-search')
      await sleep(2500)
      return { rects: await t.value(RECTS('.tf-panel, .tf-panel *')) }
    },
    shot: 'page'
  },
  // A browser card's chrome, mounted at its own size.
  card: {
    run: async (t) => {
      const r = await t.value(`(async () => { ${MOUNT('src/renderer/src/nodes/BrowserNode.tsx', `(React, mod, flow) => React.createElement(flow.ReactFlowProvider, null, React.createElement(mod.BrowserNode, { data: { node: ${JSON.stringify(browserCard)} }, selected: false }))`, 'width:384px;height:240px')} })().catch((e) => 'ERR ' + String(e).slice(0, 300))`)
      if (r !== 'mounted') throw new Error(r)
      await sleep(1200)
      const box = await t.value(`(() => { const b = document.querySelector('.browser-node').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      return { rects: await t.value(RECTS('.browser-node, .browser-node *')), clip: box }
    }
  },
  // The sealed slot, empty (the shape a note line `🔒 <name>` draws).
  slot: {
    run: async (t) => {
      const r = await t.value(`(async () => { ${MOUNT('src/renderer/src/nodes/SecretSlot.tsx', `(React, mod) => React.createElement('div', { className: 'cr-secret-slots', style: { width: '320px', background: 'var(--cream-hi)' } }, React.createElement(mod.SecretSlot, { name: 'openai-key', entry: null, put: () => Promise.reject(new Error('no store')) }))`)} })().catch((e) => 'ERR ' + String(e).slice(0, 300))`)
      if (r !== 'mounted') throw new Error(r)
      await sleep(800)
      const box = await t.value(`(() => { const e = document.querySelector('.cr-secret-slot'); const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      return { rects: await t.value(RECTS('.cr-secret-slot, .cr-secret-slot *')), clip: { x: box.x - 12, y: box.y - 8, width: Math.ceil(box.width) + 24, height: Math.ceil(box.height) + 16 } }
    }
  },
  // The eaten state: set ✓ · updated <when> · served ✓, the field empty.
  setslot: {
    run: async (t) => {
      const r = await t.value(`(async () => { ${MOUNT('src/renderer/src/nodes/SecretSlot.tsx', `(React, mod) => React.createElement('div', { className: 'cr-secret-slots', style: { width: '320px', background: 'var(--cream-hi)' } }, React.createElement(mod.SecretSlot, { name: 'openai-key', entry: { name: 'openai-key', updatedAt: Date.parse('2026-11-29T13:49:00+08:00'), served: true }, put: () => Promise.reject(new Error('no store')) }))`)} })().catch((e) => 'ERR ' + String(e).slice(0, 300))`)
      if (r !== 'mounted') throw new Error(r)
      await sleep(800)
      const box = await t.value(`(() => { const e = document.querySelector('.cr-secret-slot'); const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
      return { rects: await t.value(RECTS('.cr-secret-slot, .cr-secret-slot *')), clip: { x: box.x - 12, y: box.y - 8, width: Math.ceil(box.width) + 24, height: Math.ceil(box.height) + 16 } }
    }
  }
}

const wanted = process.argv.slice(2)
for (const [name, scene] of Object.entries(scenes)) {
  if (wanted.length && !wanted.includes(name)) continue
  const t = await tab(cdp)
  await open(t, scene.early, scene.size, scene.page)
  const info = await scene.run(t)
  await sleep(700)
  await t.shot(ref(`p4-${name}.png`), info.clip)
  writeFileSync(out(`p4-${name}-rects.json`), JSON.stringify({ clip: info.clip ?? null, rects: info.rects }, null, 1))
  console.log('shot', name, t.errors.length ? t.errors.slice(0, 2) : '')
  t.errors.length = 0
  await t.close()
}
process.exit(0)
