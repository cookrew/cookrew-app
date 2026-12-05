// The shell's words and numbers (M16), from the renderer itself, as the oracle
// for app/shell_words.go and app/wall_store.go. stdin: {fn, args} per line;
// stdout: {out} per line. The ⋯ rows are rendered to static markup and read
// back, so their words are the components' own, not a copy of them.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = `
export { eventMeta, eventDetail, groupedLine, kindFor, coalesceIndex } from './src/renderer/src/event-log.ts'
export { parseUpdateStatus, UPDATE_ROW_NOTE, UPDATE_AUTO_NOTE } from './src/shared/update-check.ts'
export { TELEMETRY_ROW_NOTE } from './src/shared/funnel-events.ts'
export { doorMovedSentence } from './src/shared/door-ownership.ts'
export { oldLoginSentence } from './src/renderer/src/TerminalSessionNotice.tsx'
export { deviceLabel } from './src/renderer/src/HeaderRoute.tsx'
export { tierFor, mruOrder, openingPick, stepPick, shotAge, wallView, flipOnto, withNewScreen } from './src/renderer/src/workspace-wall-store.ts'
export { FOLD_LIGHTS, FOLD_LIGHT_NAMES } from './src/renderer/src/zoom/fold-light.ts'
export { SKINS, skinInfo } from './src/shared/skins.ts'
export { switchWords } from './src/renderer/src/use/RemoteSwitch.tsx'
export { SEALED_ONLY_NOTE, SealedOnlyRowView } from './src/renderer/src/SealedOnlyRow.tsx'
export { UpdateRowsView } from './src/renderer/src/UpdateRow.tsx'
export { TelemetryRowView } from './src/renderer/src/TelemetryRow.tsx'
export { createElement } from 'react'
export { renderToStaticMarkup } from 'react-dom/server'
`
const { outputFiles: [b] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node',
  write: false, logLevel: 'error', jsx: 'automatic', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.woff2': 'empty' },
  define: { 'import.meta.env': '{}' }
})
// A file, not a data: URL: react-dom's CommonJS parts need a real require (createRequire below).
const bundle = join(mkdtempSync(join(tmpdir(), 'shell-oracle-')), 'bundle.mjs')
writeFileSync(bundle, `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(repo + 'package.json')});\n` + b.text)
const v = await import(pathToFileURL(bundle).href)
rmSync(dirname(bundle), { recursive: true, force: true })

// The rows as a person reads them: each button's class, disabled, and the words of its label and note.
const rows = (html) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => {
  const text = (cls) => {
    const m = new RegExp(`<span class="${cls}">([\\s\\S]*?)</span>`).exec(inner)
    return m ? m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : ''
  }
  return { cls: /class="([^"]*)"/.exec(attrs)?.[1] ?? '', disabled: /disabled/.test(attrs), label: text('cr-more-label'), note: text('cr-more-note') }
})
const noop = () => {}
const fns = {
  // Every type META names (read from its source: the table is not exported), with its meta.
  metaTable: () => {
    const src = readFileSync(join(repo, 'src/renderer/src/event-log.ts'), 'utf8')
    const body = src.slice(src.indexOf('const META'), src.indexOf('const FALLBACK_META'))
    const types = [...body.matchAll(/^\s+'([^']+)':\s*\{/gm)].map((m) => m[1])
    return Object.fromEntries(types.map((t) => [t, v.eventMeta(t)]))
  },
  eventMeta: (type) => v.eventMeta(type),
  eventDetail: (e) => v.eventDetail(e) ?? null,
  groupedLine: (type, n) => v.groupedLine(type, n),
  kindFor: (type) => v.kindFor(type) ?? null,
  coalesceIndex: (toasts, event, now) => v.coalesceIndex(toasts, event, now),
  parseUpdateStatus: (raw) => v.parseUpdateStatus(raw),
  updateRows: (status) => rows(v.renderToStaticMarkup(v.createElement(v.UpdateRowsView, { status, onToggle: noop, onOpen: noop, onRestart: noop })))
    .filter((row) => row.label !== ''),
  telemetryRow: (status) => rows(v.renderToStaticMarkup(v.createElement(v.TelemetryRowView, { status, onToggle: noop }))),
  sealedRow: (on) => rows(v.renderToStaticMarkup(v.createElement(v.SealedOnlyRowView, { on, onToggle: noop }))),
  doorMoved: (team, by) => v.doorMovedSentence(team, by),
  oldLogin: (session) => v.oldLoginSentence(session),
  deviceLabel: (name) => v.deviceLabel(name),
  tierFor: (w, h) => v.tierFor(w, h ?? undefined),
  mruOrder: (ws, recent) => v.mruOrder(ws, recent).map((w) => w.id),
  openingPick: (n) => v.openingPick(n),
  stepPick: (p, n, by) => v.stepPick(p, n, by),
  shotAge: (at, now) => v.shotAge(at, now),
  wallView: (input) => {
    const view = v.wallView({ ...input, workspaces: v.withNewScreen(input.workspaces), height: input.height ?? undefined })
    return { tier: view.tier, picked: view.picked?.id ?? null, screens: view.screens.map((s) => [s.id, s.kind, s.age, s.distance, s.transform, s.zIndex, s.opacity, s.shade, s.mirror, s.picked, s.live]) }
  },
  flipOnto: (from, to) => v.flipOnto(from, to),
  foldLights: () => v.FOLD_LIGHTS.map((l) => [l, v.FOLD_LIGHT_NAMES[l]]),
  skinName: (id) => v.skinInfo(id).name,
  switchWords: (platform) => v.switchWords(platform),
  notes: () => ({ telemetry: v.TELEMETRY_ROW_NOTE, update: v.UPDATE_ROW_NOTE, auto: v.UPDATE_AUTO_NOTE, sealed: v.SEALED_ONLY_NOTE })
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { fn, args } = JSON.parse(line)
  let out
  try {
    out = fns[fn](...(args ?? []))
  } catch (e) {
    out = { error: String(e?.message ?? e) }
  }
  process.stdout.write(JSON.stringify({ out: out === undefined ? null : out }) + '\n')
}
