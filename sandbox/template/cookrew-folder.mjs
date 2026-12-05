// WHICH COOKREW GOES INTO THE TEMPLATE (build.mjs --cookrew): the pure part, apart from
// the E2B SDK build.mjs loads.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { checkLinuxFolder } from '../../scripts/check-mygo-linux.mjs'

/**
 * WHICH COOKREW A FOLDER IS: the MyGo app (cookrew and its daemon's node, cookrewd, side by
 * side: start.sh runs it), an Electron linux-unpacked folder, or a source tree.
 */
export function cookrewKind(dir) {
  if (existsSync(path.join(dir, 'cookrew')) && existsSync(path.join(dir, 'cookrewd'))) return 'mygo'
  if (existsSync(path.join(dir, 'cookrew'))) return 'electron'
  return 'source'
}

/**
 * The MyGo folder an archive holds (the release asset: one folder at its top), unpacked
 * into into; a folder is itself.
 */
export function unpackCookrew(given, into) {
  if (!given.endsWith('.tar.gz')) return given
  execFileSync('tar', ['-xzf', given, '-C', into], { stdio: 'inherit' })
  const top = readdirSync(into)
  if (top.length !== 1) throw new Error(`${given} holds ${top.length} entries at its top, not the one folder of a Cookrew build`)
  return path.join(into, top[0])
}

/**
 * A MyGo folder must be the whole Linux x64 app (check-mygo-linux.mjs): an E2B VM is
 * x86-64, and a folder missing its daemon or still holding Electron would start nothing.
 */
export function mygoProblems(dir) {
  return checkLinuxFolder(dir, { arch: 'x64' })
    .filter((r) => !r.ok)
    .map((r) => `${r.what}${r.why ? ` (${r.why})` : ''}`)
}
