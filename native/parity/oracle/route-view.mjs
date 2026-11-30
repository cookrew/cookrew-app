// route-view.ts and quota-view.ts as the oracle for app/route.go. stdin: {state, now} per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = `export * from './src/shared/route-view.ts'; export * from './src/shared/quota-view.ts'`
const { outputFiles: [b] } = await build({ absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const v = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const or = (x) => x ?? ''
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { state: s, now } = JSON.parse(line)
  const st = v.statusLine(s)
  const out = {
    status: [st.status, st.text, or(st.source), or(st.action?.label), or(st.action?.line)],
    ticks: s.harnesses.map((h) => v.harnessTicks(h).map((t) => [t.label, t.ok, or(t.line), t.act === 'dock', or(t.why)])),
    choices: v.routeChoices(s.models),
    live: s.live.map((d) => [v.routeHead(d), or(v.ruleTitle(d)), v.decisionFacts(d)]),
    quotas: s.quotas.map((q) => [or(v.maskAccount(q.account)), v.quotaFacts(q, now), q.windows.map((w) => {
      const x = v.windowView(w, now)
      return [x.name, x.left, or(x.resets), or(x.tokens), or(x.value), or(x.note), x.leftFill, x.hot]
    })]),
    mcp: v.mcpLibraryLine(s.mcpServers)
  }
  process.stdout.write(JSON.stringify(out) + '\n')
}
