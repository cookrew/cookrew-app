// stage/deck.ts · settleStep, sheetPose, pagerWindow, pagerEdge as the oracle for
// app/p1_deck_logic.go. stdin: one JSON case per line
//   { settle: [drag, flick, at, count], pose: offset, pager: [count, current, max] }
// out: { settle, pose: {transform, hidden}, window: {from, to}, edges: [..] }
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/stage/deck.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { settleStep, sheetPose, pagerWindow, pagerEdge } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  const pose = sheetPose(c.pose)
  const win = pagerWindow(...c.pager)
  const edges = []
  for (let i = win.from; i < win.to; i++) edges.push(pagerEdge(i, win, c.pager[0]))
  process.stdout.write(JSON.stringify({ settle: settleStep(...c.settle), pose: { transform: pose.transform, hidden: pose.visibility === 'hidden' }, window: win, edges }) + '\n')
}
