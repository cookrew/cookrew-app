// Bundles replica/stage.ts for the console (Go, js/wasm) into stage.js, which
// native/app/p2_replica_stage_js.go embeds. The renderer's own replica code is
// the source; nothing is rewritten for the console.
//
//   node native/replica/build.mjs
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { existsSync, statSync, writeFileSync } from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const { outputFiles } = await build({
  absWorkingDir: repo,
  entryPoints: [path.join(here, 'stage.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'P2ReplicaBundle',
  platform: 'browser',
  target: 'es2022',
  write: false,
  logLevel: 'error',
  plugins: [
    {
      name: 'repo-alias',
      setup(b) {
        // The renderer's modules are TypeScript: resolve the extensionless path to its file.
        b.onResolve({ filter: /^@repo\// }, (args) => {
          const base = path.join(repo, args.path.slice('@repo/'.length))
          for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
            if (existsSync(candidate) && statSync(candidate).isFile()) return { path: candidate }
          }
          return { path: base }
        })
      }
    }
  ]
})
// The Go side embeds it from its own package directory (embed cannot reach up a level).
const out = path.join(repo, 'native/app/p2_replica_stage.js')
writeFileSync(out, outputFiles[0].text)
console.log(`stage.js ${(outputFiles[0].contents.length / 1024).toFixed(0)} KB`)

// The recorder bundle (a fixture generator, not shipped): native/replica/record.js.
{
  const { outputFiles: rec } = await build({
    absWorkingDir: repo,
    entryPoints: [path.join(here, 'record.ts')],
    bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false, logLevel: 'error',
    plugins: [{ name: 'repo-alias', setup(b) { b.onResolve({ filter: /^@repo\// }, (args) => {
      const base = path.join(repo, args.path.slice('@repo/'.length))
      for (const c of [base, `${base}.ts`, path.join(base, 'index.ts')]) if (existsSync(c) && statSync(c).isFile()) return { path: c }
      return { path: base }
    }) } }]
  })
  writeFileSync(path.join(here, 'record.js'), rec[0].text)
  console.log(`record.js ${(rec[0].contents.length / 1024).toFixed(0)} KB`)
}
