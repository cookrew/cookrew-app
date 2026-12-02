// shared/rooms.ts · parseRoomViews as the oracle for the console's selected
// sandbox (app/p4_selected_sandbox.go · p4RoomViews).
// stdin: one /v2/me/rooms body per line (JSON); stdout: the rooms, or null.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/rooms.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const rooms = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  process.stdout.write(JSON.stringify(rooms.parseRoomViews(JSON.parse(line))) + '\n')
}
