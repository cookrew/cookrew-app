// shared/path-badge.ts · pathBadgeView (and reach-names.ts · addressFromTrustedName)
// as the oracle for app/p7_path_badge.go.
// stdin: one PathBadgeInput per line (JSON); stdout: its PathBadgeView.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/path-badge.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const path = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  process.stdout.write(JSON.stringify(path.pathBadgeView(JSON.parse(line))) + '\n')
}
