// shared/agent-name.ts · nameFromPrompt as the oracle for app/agent_name.go. stdin: one JSON string per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/agent-name.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { nameFromPrompt } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) if (line.trim()) process.stdout.write(JSON.stringify(nameFromPrompt(JSON.parse(line))) + '\n')
