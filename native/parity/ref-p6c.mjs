// P6's rooms, the member's side (room-chat/: MemberRoomsShelf, MachineRoomRow,
// use-devices-rooms, MemberRoomView, MemberCards), on the reference page with
// the bridge given the rooms of parity/p6-rooms.json (chatRooms, chatRoom,
// chatCards, chatCardThumb, chatCardNote; the rest answer nothing). Desk 1180×760, ×1, light.
//
//   node native/parity/ref-p6c.mjs [cdp] [server] [scene]
//
// Writes parity/ref/p6-<scene>.png and parity/out/p6c-rects.json.
import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../scripts/site-demo/cdp.mjs'

const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const cdp = Number(process.argv[2] ?? 9347)
const port = Number(process.argv[3] ?? 5407)
const only = process.argv[4]
const ref = (name) => path.join(here, 'ref', name)
const out = (name) => path.join(here, 'out', name)
mkdirSync(path.join(here, 'out'), { recursive: true })
const ROOMS = readFileSync(path.join(here, 'p6-rooms.json'), 'utf8')
const RECTS = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return { cls: String(e.className?.baseVal ?? e.className ?? '').slice(0, 50), tag: e.tagName, text: (e.childElementCount ? '' : (e.textContent || e.value || e.placeholder || '')).slice(0, 70), x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), font: s.font.slice(0, 60), color: s.color, bg: s.backgroundColor, border: s.borderTopWidth + ' ' + s.borderTopColor, radius: s.borderRadius, pad: s.padding, shadow: s.boxShadow.slice(0, 60), ls: s.letterSpacing } })`

// The bridge, before the app reads it: every answer from the one fixture (`mode` picks a variant).
const PATCH = (mode) => `(api) => {
  const R = ${ROOMS}
  const mode = ${JSON.stringify(mode)}
  const ok = (value) => Promise.resolve({ ok: true, value })
  api.chatRooms = () => ok(R.rooms)
  api.chatRoom = (deviceId) => {
    const room = R.room[deviceId]
    if (!room) return Promise.resolve({ ok: false, error: 'no_room' })
    return ok({ room: mode === 'ended' ? { ...room, state: 'ended' } : room, messages: R.messages[deviceId] ?? [] })
  }
  api.chatWatch = () => Promise.resolve(true)
  api.onChatEvent = () => () => undefined
  api.chatPost = () => new Promise(() => undefined)
  api.chatSend = () => new Promise(() => undefined)
  api.chatCards = (deviceId) => ok(R.cards[deviceId] ?? { workspace: '', cards: [] })
  api.chatCardThumb = () => ok(R.thumb)
  api.chatCardNote = (_d, id) => ok(R.notes[id])
}`

const scenes = {
  // The devices stop: Shared with you (another account's room) and the owner's room on Build Server's card.
  'rooms-devices': { mode: 'open', open: false },
  // OPEN on Shared with you: the member's view of @mira's sandbox.
  'room-member': { mode: 'open', open: true },
  // The same room, ended: the box closed with the sentence, the note read only.
  'room-ended': { mode: 'ended', open: true }
}

const t = await tab(cdp)
const dump = existsSync(out('p6c-rects.json')) ? JSON.parse(readFileSync(out('p6c-rects.json'), 'utf8')) : {}
for (const [name, sc] of Object.entries(scenes)) {
  if (only && only !== name) continue
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { if (!sessionStorage.getItem('walked')) { localStorage.clear(); sessionStorage.setItem('walked', '1') } } catch {}" })
  await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.__refPatch = ${PATCH(sc.mode)}` })
  await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
  await t.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
  await t.go(`http://127.0.0.1:${port}/`)
  await sleep(8000)
  await t.value(`(() => { document.querySelector('button[aria-label="devices"]')?.click(); return 1 })()`)
  await sleep(2500)
  if (sc.open) {
    console.log(name, await t.value(`(() => { const b = [...document.querySelectorAll('.cr-room-shelf button')].find((e) => e.textContent.trim() === 'OPEN'); if (!b) return 'no OPEN'; b.click(); return 'opened' })()`))
    await sleep(2500)
  }
  // A one-off entry is taken to its end; a loop held at its first frame.
  await t.value(`document.getAnimations().forEach((a) => { if (Number.isFinite(a.effect?.getComputedTiming?.().endTime)) a.finish(); else { a.pause(); a.currentTime = 0 } })`)
  await sleep(300)
  await t.shot(ref(`p6-${name}.png`))
  dump[name] = await t.value(RECTS('.cr-room-shelf, .cr-room-shelf *, .cr-room-row, .cr-room-row *, .cr-room-view, .cr-room-view *, .zv-machine-label, .zv-machine-label *'))
  console.log(name, dump[name].length, 'rects')
}
writeFileSync(out('p6c-rects.json'), JSON.stringify(dump, null, 1))
await t.close()
process.exit(0)
