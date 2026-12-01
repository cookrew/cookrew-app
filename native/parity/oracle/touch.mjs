// browser-stream.ts · updateTouchGesture/releaseTouchGesture/viewToFramePoint as the oracle for app/cast_touch.go.
// stdin: one JSON case per line: {steps:[{phase, pointerId, x, y} | {release:true}]} → [message|null, …]
//        or {fit:{left,top,width,height}, frameW, frameH, x, y} → {x, y}
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/browser-stream.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const m = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  if (c.fit) {
    process.stdout.write(JSON.stringify(m.viewToFramePoint(c.x, c.y, c.fit, c.frameW, c.frameH)) + '\n')
    continue
  }
  let state = m.emptyTouchGesture()
  const out = []
  for (const s of c.steps) {
    const update = s.release ? m.releaseTouchGesture(state) : m.updateTouchGesture(state, s.phase, { pointerId: s.pointerId, x: s.x, y: s.y })
    if (update) state = update.state
    out.push(update ? update.message : null)
  }
  process.stdout.write(JSON.stringify(out) + '\n')
}
