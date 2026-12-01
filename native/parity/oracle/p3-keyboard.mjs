// useRemoteKeyboard.ts · keyMsgsForInput and typedAfter as the oracle for the
// phone's keyboard on a remote page (app/p3_keyboard.go).
// stdin: one case per line, {"inputType", "data", "text"}; stdout: {"msgs", "typed"}.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/useRemoteKeyboard.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const kb = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  process.stdout.write(JSON.stringify({ msgs: kb.keyMsgsForInput(c.inputType, c.data), typed: kb.typedAfter(c.text, c.inputType, c.data) }) + '\n')
}
