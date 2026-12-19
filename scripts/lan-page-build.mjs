#!/usr/bin/env node
/**
 * A MACHINE'S OWN PAGE: the wasm console's web build made into the page this
 * app's LAN server hands a phone on the same Wi-Fi (mobile-server.ts), written
 * to out/lan-page, beside out/daemon, so the daemon finds it at ../lan-page and
 * every package that ships out/ ships it. It replaced the React renderer
 * (out/renderer), which is gone (owner, 2026-12-20).
 *
 *   node scripts/lan-page-build.mjs           MyGo web build, then the page
 *   LAN_PAGE_WEB=<dir> node …                 from an existing web build (native/build/web)
 *
 * The page is console-wasm.mjs's with COOKREW_CONSOLE_PAGE=lan: no console mode,
 * <meta name="cookrew-machine" content="self"> (its API is the origin that served
 * it, connect_web.go · lanClient), and each wasm part beside its brotli copy.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = process.env.LAN_PAGE_OUTDIR ?? path.join(root, 'out/lan-page')
const version = process.env.COOKREW_CONSOLE_VERSION ?? JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version

let web = process.env.LAN_PAGE_WEB
if (!web) {
  execFileSync('go', ['tool', 'mygo', 'build', '-platform', 'web'], { cwd: path.join(root, 'native'), stdio: 'inherit' })
  web = path.join(root, 'native/build/web')
}
rmSync(output, { recursive: true, force: true })
execFileSync(process.execPath, [path.join(root, 'scripts/console-wasm.mjs'), web, output], {
  stdio: 'inherit',
  env: { ...process.env, COOKREW_CONSOLE_PAGE: 'lan', COOKREW_CONSOLE_VERSION: version }
})
console.log(`lan page: ${path.relative(root, output)}`)
