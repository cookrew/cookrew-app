#!/usr/bin/env node
/**
 * cookrewd's build (D0 of the move off Electron): src/main bundled with
 * `electron` aliased to src/main/daemon/electron-shim.ts, entered through
 * src/main/daemon/entry.ts (which refuses to boot unless isolated), written to
 * out/daemon/index.js, where the code's relative paths (../lan-page, ../../resources,
 * ../../cli) land.
 *
 *   node scripts/daemon-build.mjs            build
 *   npm run daemon:smoke                     build and run it, isolated
 *
 * Do not start out/daemon/index.js by hand: it shares the live app's world
 * unless a launcher isolates it, and entry.ts will refuse. COOKREWD_OUTDIR
 * writes elsewhere (the unit test builds into a temp folder).
 */
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DIAL_READERS, turnParsersDigest } from './turn-parsers-digest.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shim = path.join(root, 'src/main/daemon/electron-shim.ts')
/** What the daemon loads from node_modules at run time: package.json's dependencies must be exactly these. */
export const DAEMON_EXTERNAL = ['node-pty']
// What ships in node_modules is package.json's dependencies (electron-builder): exactly what stays
// external here, or a package either ships whole for nothing or is missing at run time.
const shipped = Object.keys(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies ?? {}).sort()
if (shipped.join() !== [...DAEMON_EXTERNAL].sort().join()) {
  console.error(`cookrewd build: package.json dependencies (${shipped.join(', ')}) must be exactly the daemon's externals (${DAEMON_EXTERNAL.join(', ')})`)
  process.exit(1)
}
const outdir = process.env.COOKREWD_OUTDIR ?? path.join(root, 'out/daemon')

/** Resolves `electron` to the shim before esbuild decides what is external. */
const electronShim = {
  name: 'electron-shim',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: shim }))
  }
}

try {
  await build({
    entryPoints: {
      index: path.join(root, 'src/main/daemon/entry.ts'),
      'storage-gc-worker': path.join(root, 'src/main/storage-gc-worker-entry.ts')
    },
    outdir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    // Every dependency is bundled except the native one (node-pty: a .node addon and its spawn-helper
    // are files on disk). The package ships no other node_modules: copying whole packages was 25 MB
    // of every download (viem alone 7 MB, of which the daemon uses one signer).
    external: DAEMON_EXTERNAL,
    // Whitespace and syntax only: 9.3 MB becomes 6. The names stay, so a stack in a crash report
    // or a CPU profile still says which function; lineLimit keeps its line numbers useful.
    minifyWhitespace: true,
    minifySyntax: true,
    lineLimit: 160,
    plugins: [electronShim],
    // What a kept turn record was made by (src/main/kept-turns.ts), and what a kept reading of a card's
    // dials was (src/main/kept-dials.ts): another digest, and it is read again.
    define: {
      __COOKREW_TURN_PARSERS__: JSON.stringify(await turnParsersDigest(root)),
      __COOKREW_DIAL_READERS__: JSON.stringify(await turnParsersDigest(root, DIAL_READERS))
    },
    sourcemap: 'linked',
    logLevel: 'warning',
    banner: {
      // Bundled ESM still meets require() in some dependencies' CJS paths. A
      // global rather than a top-level `const require`, so no bundled module's
      // own `require` can collide with it.
      js: "import { createRequire as __cookrewdCreateRequire } from 'node:module'; globalThis.require ??= __cookrewdCreateRequire(import.meta.url);"
    }
  })
  console.log(`cookrewd: ${path.relative(root, path.join(outdir, 'index.js'))}`)
} catch (error) {
  console.error('cookrewd build failed:', error)
  process.exit(1)
}
