// pets/pet-pick.ts, pet-dock.ts, pet-morph.ts, stage-floor.ts, ItemPets.tsx ·
// itemFaceOf (with stage-select.ts and zoom-model.ts) as the oracle for
// app/pet_pick.go, pet_dock.go and pet_items.go. stdin: one case per line.
// The two face letters live inside components (ItemPets.tsx · BrowserFace and
// the note coin); their expressions are quoted here as written there.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = [
  "export * from './src/renderer/src/pets/pet-pick'",
  "export * as dock from './src/renderer/src/pets/pet-dock'",
  "export { faceTransform } from './src/renderer/src/pets/pet-morph'",
  "export { stageFloor } from './src/renderer/src/pets/stage-floor'",
  "export { itemFaceOf } from './src/renderer/src/pets/ItemPets'",
  "export { firstLine, hostPath } from './src/renderer/src/stage/stage-select'",
  "export { hostOf } from './src/shared/item-look'"
].join('; ')
const { outputFiles: [b] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node',
  write: false, logLevel: 'error', jsx: 'automatic', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' }
})
const v = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const d = v.dock
const box = (x) => ({ left: x[0], top: x[1], width: x[2], height: x[3] })
const unbox = (x) => [x.left, x.top, x.width, x.height]
const row = (r) => ({ id: r.ID, name: r.Name, preset: r.Preset, orch: r.Orch, active: r.Active, phase: r.Phase, unread: r.Unread, lastActivityAt: r.LastActivityAt, turn: null })
// ItemPets.tsx · BrowserFace's seal and the note coin, as written there.
const browserLetter = (title) => title.trim().replace(/^[^A-Za-z0-9]*/, '').charAt(0).toUpperCase() || '·'
const noteLetter = (title) => title.trim().charAt(0).toUpperCase() || '·'
const out = (c) => {
  switch (c.op) {
    case 'pick': {
      const t = v.pickPets(c.rows.map(row), { now: c.now, max: c.max })
      return [t.pets.map((p) => [p.row.id, p.mood]), t.more.map((p) => [p.row.id, p.mood]), c.rows.map((r) => v.moodOf(row(r), c.now)), v.petMax(c.width)]
    }
    case 'byName':
      return Math.sign(v.byName(row(c.a), row(c.b)))
    case 'items': {
      const r = v.pickItems(c.ids.map((id) => ({ id, kind: 'browser' })), { owners: new Map(Object.entries(c.owners)), focus: c.focus, max: c.max })
      return [r.shown.map((x) => x.id), r.more.map((x) => x.id)]
    }
    case 'url':
      return [v.faviconOf(c.url) ?? '', v.hostPath(c.url), v.hostOf(c.url)]
    case 'geo': {
      const g = c.g
      const tag = v.nameTagSpot(box(g.face), g.side, g.vw)
      return {
        click: [v.petClick(g.open, g.id), v.petClick(g.id, g.id)],
        home: v.petHome(g.gap, g.vw),
        clamp: v.clampSpot({ x: g.x, bottom: g.bottom }, { width: g.tw, height: g.th }, { width: g.vw, height: g.vh }),
        read: v.readSpot(g.raw),
        card: v.cardPlacement(box(g.face), { width: g.cw, height: g.ch }, { width: g.vw, height: g.vh }, g.side, g.gap2, { top: g.bandTop, bottom: g.bandBottom }),
        tag: [tag.top, tag.height, tag.left ?? null, tag.right ?? null],
        strip: [d.stripFaces(g.side, g.vw), d.stripRoom(g.side, g.vw), d.dockedCount(g.n, g.side, g.vw), d.laneWidth(g.vw)],
        page: d.stripPage(g.n, g.size, g.page),
        sheetBox: unbox(d.sheetBox(box(g.full), { left: g.laneL, right: g.laneR })),
        sheetOf: unbox(d.sheetOf(box(g.full), { top: g.inT, left: g.inL, right: g.inR, bottom: g.inB })),
        middle: d.columnMiddle(g.side, box(g.full), box(g.sheet), g.tw),
        docked: d.dockedSpot(g.side, box(g.full), box(g.sheet), { width: g.tw, height: g.th }, { width: g.vw, height: g.vh }),
        row: d.rowSpot(g.side, { ...box(g.face), toolsLeft: g.tools }, { width: g.tw, height: g.th }, { width: g.vw }, g.shared),
        near: d.nearDock(g.side, box(g.troop), box(g.full), box(g.sheet)),
        order: (() => { const o = d.dockedOrder(g.ids.map((id) => ({ id })), { exclude: g.exclude, first: g.first }); return [o.members.map((m) => m.id), [...o.dim].sort()] })(),
        morph: v.faceTransform(box(g.face), box(g.troop)),
        floor: v.stageFloor({ stageBottom: g.sb, dockTop: g.dt, viewport: g.vh, trayTop: g.tt })
      }
    }
    case 'item': {
      const f = v.itemFaceOf(c.node, c.owners)
      return [f && [f.id, f.kind, f.title, f.sub, f.owners, f.icon ?? '', f.body ?? '', f.view.host, f.view.initial, f.view.line], v.firstLine(c.text), browserLetter(c.text), noteLetter(c.text)]
    }
  }
  throw new Error('unknown op ' + c.op)
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  process.stdout.write(JSON.stringify(out(JSON.parse(line))) + '\n')
}
