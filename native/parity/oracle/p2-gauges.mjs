// shared/machine-gauges.ts · parseMachineGauges, gaugeCells, as the oracle for
// app/p2_gauges.go. stdin: one JSON value per line (anything a machine might
// answer). out: { cells: GaugeCell[] | null } — null where it is no reading.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({
  absWorkingDir: repo,
  stdin: { contents: "export { parseMachineGauges, gaugeCells } from './src/shared/machine-gauges.ts'", resolveDir: repo, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error'
})
const { parseMachineGauges, gaugeCells } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const g = parseMachineGauges(JSON.parse(line))
  process.stdout.write(JSON.stringify({ cells: g ? gaugeCells(g) : null }) + '\n')
}
