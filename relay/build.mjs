#!/usr/bin/env node
/**
 * cookrew-relay's build: relay/src/main.ts and everything it reaches, as ONE
 * ESM file for node 22 with a shebang, nothing external but node's own
 * modules. The version (package.json) and LICENSES.txt are written into it,
 * and LICENSES.txt is also written beside it.
 *
 *   node relay/build.mjs                    → relay/dist/cookrew-relay.mjs
 *   node relay/build.mjs --outdir <dir>     → <dir>/cookrew-relay.mjs (the tests)
 */
import { build } from 'esbuild'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8'))

const argAt = process.argv.indexOf('--outdir')
const outdir = path.resolve(argAt >= 0 && process.argv[argAt + 1] ? process.argv[argAt + 1] : path.join(here, 'dist'))

const rule = '='.repeat(78)
const section = (title, text) => `${rule}\n${title}\n${rule}\n\n${text.trim()}\n`

/** What the program owes: its own licence, and coturn's (TURN, P2), whole. */
const licenses = [
  `cookrew-relay ${pkg.version} — licences of the software in and alongside this program.\n`,
  section('cookrew-relay — MIT License', readFileSync(path.join(here, '..', 'LICENSE'), 'utf8')),
  section(
    'coturn — BSD-3-Clause\nhttps://github.com/coturn/coturn — the TURN server cookrew-relay supervises',
    readFileSync(path.join(here, 'licenses', 'coturn-LICENSE.txt'), 'utf8')
  )
].join('\n')

/** No package may slip into the bundle: the relay depends on node and nothing else. */
const nodeOnly = {
  name: 'node-only',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      // The entry point is a path, and on Windows it starts with its drive (`D:\…`), not with a `/`.
      if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return undefined
      return args.path.startsWith('node:')
        ? { path: args.path, external: true }
        : { errors: [{ text: `"${args.path}" is a package; cookrew-relay uses node's own modules only (from ${args.importer})` }] }
    })
  }
}

const outfile = path.join(outdir, 'cookrew-relay.mjs')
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
    define: {
      __RELAY_VERSION__: JSON.stringify(pkg.version),
      __RELAY_LICENSES__: JSON.stringify(licenses)
    },
    legalComments: 'none',
    logLevel: 'warning'
  })
  chmodSync(outfile, 0o755)
  writeFileSync(path.join(outdir, 'LICENSES.txt'), licenses)
  process.stdout.write(`cookrew-relay ${pkg.version}: ${path.relative(process.cwd(), outfile) || outfile}\n`)
} catch (error) {
  process.stderr.write(`cookrew-relay build failed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
