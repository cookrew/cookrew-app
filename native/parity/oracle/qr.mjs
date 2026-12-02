// shared/qr.ts · qrMatrix as the oracle for app/qr.go. stdin: one JSON string per line; out: rows of 0/1, or null.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/qr.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { qrMatrix } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const m = qrMatrix(JSON.parse(line))
  process.stdout.write(JSON.stringify(m && m.map((r) => r.map((d) => (d ? 1 : 0)).join(''))) + '\n')
}
