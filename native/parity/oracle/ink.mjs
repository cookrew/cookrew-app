// ink-marks.ts · brushPath as the oracle for app/ink.go. stdin: {name, opts} per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/zoom/ink-marks.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { brushPath } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { name, opts } = JSON.parse(line)
  const p = brushPath(name, opts)
  process.stdout.write(JSON.stringify({ body: p.body, bristles: p.bristles, r: String(p.drop.r), x: String(p.drop.x), y: String(p.drop.y) }) + '\n')
}
