// agent-rows.ts · buildAgentRows and zoom/ink-status.ts · inkStatusOfRow as the
// oracle for the roster row's status and phase (app/p4_nodes.go).
// stdin: one case per line, {"kind":"row"|"status", …}; stdout: its answer.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const bundle = async (entry) => {
  const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
  return import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
}
const rows = await bundle('src/renderer/src/agent-rows.ts')
const ink = await bundle('src/renderer/src/zoom/ink-status.ts')
const ext = await bundle('src/shared/external-url.ts')
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  if (c.kind === 'openmode') {
    process.stdout.write(JSON.stringify({ mode: ext.externalOpenMode(c.canBridge === true, c.url) }) + '\n')
  } else if (c.kind === 'status') {
    process.stdout.write(JSON.stringify({ status: ink.inkStatusOfRow(c.phase, c.unread === true) }) + '\n')
  } else {
    const out = rows.buildAgentRows({ roster: c.roster, activities: c.activities, now: c.now })
    const all = [...out.live, ...out.quiet].map((r) => ({ id: r.id, phase: r.phase, unread: r.unread, turn: r.turn !== null }))
    process.stdout.write(JSON.stringify(all.sort((a, b) => (a.id < b.id ? -1 : 1))) + '\n')
  }
}
