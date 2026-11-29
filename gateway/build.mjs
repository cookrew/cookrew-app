#!/usr/bin/env node
/**
 * cookrew-gateway's build: gateway/src/main.ts and everything it reaches, as
 * ONE ESM file for node 22 with a shebang, nothing external but node's own
 * modules. The version (package.json) is written into it.
 *
 *   node gateway/build.mjs                    → gateway/dist/cookrew-gateway.mjs
 *   node gateway/build.mjs --outdir <dir>     → <dir>/cookrew-gateway.mjs (the tests)
 */
import { build } from 'esbuild'
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8'))

const argAt = process.argv.indexOf('--outdir')
const outdir = path.resolve(argAt >= 0 && process.argv[argAt + 1] ? process.argv[argAt + 1] : path.join(here, 'dist'))

/** No package may slip into the bundle: the gateway depends on node and nothing else. */
const nodeOnly = {
  name: 'node-only',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return undefined
      return args.path.startsWith('node:')
        ? { path: args.path, external: true }
        : { errors: [{ text: `"${args.path}" is a package; cookrew-gateway uses node's own modules only (from ${args.importer})` }] }
    })
  }
}

const outfile = path.join(outdir, 'cookrew-gateway.mjs')
try {
  mkdirSync(outdir, { recursive: true })
  await build({
    entryPoints: [path.join(here, 'src', 'main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    plugins: [nodeOnly],
    banner: { js: '#!/usr/bin/env node' },
    define: { __GATEWAY_VERSION__: JSON.stringify(pkg.version) },
    legalComments: 'none',
    logLevel: 'warning'
  })
  chmodSync(outfile, 0o755)
  process.stdout.write(`cookrew-gateway ${pkg.version}: ${path.relative(process.cwd(), outfile) || outfile}\n`)
} catch (error) {
  process.stderr.write(`cookrew-gateway build failed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
