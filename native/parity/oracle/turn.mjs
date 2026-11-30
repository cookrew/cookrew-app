// turn-view-model.ts · turnViewOf as the oracle for app/turn.go.
// stdin: one TerminalActivity per line; stdout: its TurnViewModel.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/turn-view-model.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { turnViewOf } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) if (line.trim()) process.stdout.write(JSON.stringify(turnViewOf(JSON.parse(line))) + '\n')
