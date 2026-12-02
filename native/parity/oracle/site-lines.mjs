// renderer site-lines.ts as the oracle for app/site_lines.go. stdin: one JSON case per line:
// {card, query} → {lines, hidden} · {decode} → readableUrl(decode)
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/site-lines.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const m = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  const out = typeof c.decode === 'string' ? m.readableUrl(c.decode) : m.siteLines({ kind: 'browser', ...c.card }, c.query)
  process.stdout.write(JSON.stringify(out) + '\n')
}
