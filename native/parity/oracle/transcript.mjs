// markdown.ts · parseMarkdown and chat-fold.ts · chatLegsOf as the oracle for
// app/markdown.go and app/chatfold.go. stdin: {md} or {block} per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const load = async (entry) => {
  const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
  return import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
}
const { parseMarkdown } = await load('src/renderer/src/markdown.ts')
const { chatLegsOf, chatFoldLabel, latestStepLine } = await load('src/renderer/src/chat-fold.ts')
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const q = JSON.parse(line)
  const out = q.md !== undefined ? parseMarkdown(q.md) : chatLegsOf(q.block).map((leg) => ({ ...leg, label: chatFoldLabel(leg.fold), now: latestStepLine(leg.fold.steps) }))
  process.stdout.write(JSON.stringify(out) + '\n')
}
