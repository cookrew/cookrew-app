// event-log.ts · latencyRows, formatDuration, METRIC_ORDER and eventMeta's metric,
// as the oracle for app/p1_metrics_logic.go. stdin: one JSON case per line:
//   { events: [{ type, durationMs }], ms: [number | "NaN" | "Infinity" | "-Infinity"] }
// out: { rows: [{ type, label, stats }], durations: [string], counts: {metric: n}, order: [...] }
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({
  absWorkingDir: repo,
  stdin: { contents: "export { latencyRows, formatDuration, METRIC_ORDER, eventMeta } from './src/renderer/src/event-log.ts'", resolveDir: repo, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error'
})
const { latencyRows, formatDuration, METRIC_ORDER, eventMeta } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const num = (v) => (typeof v === 'string' ? Number(v) : v)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  const events = c.events.map((e) => ({ type: e.type, durationMs: e.durationMs === undefined ? undefined : num(e.durationMs), timestamp: 0, entityId: '', entityName: '', workspaceId: '', workspaceName: '', actor: 'agent' }))
  const counts = {}
  for (const e of events) {
    const m = eventMeta(e.type).metric
    if (m) counts[m] = (counts[m] ?? 0) + 1
  }
  process.stdout.write(JSON.stringify({ rows: latencyRows(events), durations: c.ms.map((m) => formatDuration(num(m))), counts, order: METRIC_ORDER }) + '\n')
}
