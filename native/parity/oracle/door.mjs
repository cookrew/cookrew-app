// workspace-door.ts · removeLines as the oracle for app/workspace_remove.go. stdin: {plan, done, worktree} per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/workspace-door.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { removeLines } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const q = JSON.parse(line)
  process.stdout.write(JSON.stringify(removeLines(q.plan, q.done, q.worktree)) + '\n')
}
