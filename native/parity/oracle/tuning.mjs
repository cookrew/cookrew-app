// agent-tuning.ts, model-pick.ts, route-view.ts (the dial's half) and zoom-bar.ts
// as the oracle for app/tuning.go and app/model_pick.go. stdin: one case per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = [
  "export * from './src/shared/agent-tuning.ts'",
  "export * from './src/shared/model-pick.ts'",
  "export { routeDialLines, routeDialInput, shortRoute } from './src/shared/route-view.ts'",
  "export { tuneSummary, cleanModelName } from './src/renderer/src/zoom-bar.ts'"
].join('; ')
const { outputFiles: [b] } = await build({ absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const v = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const n = (x) => (x === undefined ? null : x)
const dial = (d) => [d.knob, d.label, d.title, n(d.reading), n(d.current), d.rows.map((r) => [r.value, r.state]), n(d.asked), n(d.outcome), n(d.note), v.chipText(d)]
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  const st = c.state
  const tuning = st?.tuning ?? null
  const rail = v.tuneRailView({ state: st, phase: c.phase, remote: c.remote })
  const rows = v.modelRows(c.routeChoices)
  const vis = v.visibleModelRows(rows, { query: c.query, all: c.all, keep: c.keep })
  const current = v.currentModelValue(c.route?.route ?? null, tuning)
  const words = v.tuningWords(tuning)
  const lines = v.routeDialLines(c.route)
  const input = v.routeDialInput({ allowed: c.allowed, routeChoices: st?.choices?.route ?? null, state: c.route })
  const sum = v.tuneSummary({ dials: rail?.dials ?? [], routeDial: c.routeDial, route: c.route?.route })
  const pick = (x) => (x === null ? null : [x.route ?? '', x.alias ?? ''])
  const out = {
    rail: rail === null ? null : [n(rail.caveat), n(rail.locked), rail.dials.map(dial)],
    tag: [v.tuningTag(tuning) ?? '', v.tuningTitle(tuning) ?? '', n(words.model), n(words.effort)],
    rows: rows.map((r) => [r.value, r.label, r.section]),
    vis: [vis.rows.map((r) => r.value), vis.hidden],
    current: n(current),
    chips: c.values.map((x) => [v.modelChipText(x), pick(v.parseModelPick(x)), v.shortRoute(x)]),
    ask: (() => { const a = v.modelAskState(st?.asks ?? [], current, tuning); return a === null ? null : [a.asked, a.outcome] })(),
    lines: [lines.value, n(lines.turn), n(lines.note), n(lines.flag)],
    input: input === null ? null : [input.choices, n(input.notRoutable)],
    sum: [sum.model, n(sum.effort)]
  }
  process.stdout.write(JSON.stringify(out) + '\n')
}
