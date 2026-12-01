// renderer path/bridge-outbox.ts as the oracle for core/source/bridge_outbox.go. stdin: one JSON case per line:
// {op:"coalesce", a, b} → string|null · {op:"aimed", text} → bool · {op:"strip", batch:[{text,at}], check} → {items, keysHeld}
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/path/bridge-outbox.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const m = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  let out
  if (c.op === 'coalesce') out = m.coalesceInput(c.a, c.b)
  else if (c.op === 'aimed') out = m.aimedInput(c.text)
  else {
    const check = { now: c.check.now, keysHeld: c.check.keysHeld }
    if (c.check.heardAt >= 0) check.heardAt = c.check.heardAt
    if (c.check.until >= 0) check.until = c.check.until
    const r = m.stripStale(c.batch, check)
    out = { items: r.items.map((i) => i.text), keysHeld: r.keysHeld }
  }
  process.stdout.write(JSON.stringify(out) + '\n')
}
