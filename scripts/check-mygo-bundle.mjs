#!/usr/bin/env node
/**
 * Is this bundle the MyGo app? (P8: 0.7.0 moves the window off Electron.)
 *
 *   node scripts/check-mygo-bundle.mjs release/mac-arm64/Cookrew.app
 *
 * The bundle electron-builder makes must hold, after scripts/mygo-graft.cjs:
 *
 *   Contents/MacOS/Cookrew       the MyGo app — a Go binary, not Electron's
 *   Contents/MacOS/cookrewd      the Electron binary it replaced, for the daemon's Node
 *   Contents/Resources/app.asar  with out/daemon/index.js inside
 *   Info.plist                   NSPrincipalClass NSApplication (Electron's AtomApplication
 *                                is not a class of the MyGo binary)
 *
 * Exit 0 when it is, 1 when not, 2 on a bad argument. Never launches anything.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const app = process.argv[2]
if (!app) {
  console.error('usage: check-mygo-bundle.mjs <Cookrew.app>')
  process.exit(2)
}
const contents = path.join(app, 'Contents')
let failed = 0
const pass = (what) => console.log(`  PASS  ${what}`)
const fail = (what, why) => {
  console.log(`  FAIL  ${what}`)
  if (why) console.log(`        ${String(why).split('\n').slice(0, 3).join('\n        ')}`)
  failed = 1
}

const plistFile = path.join(contents, 'Info.plist')
const named = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', plistFile], { encoding: 'utf8' }).trim()
const exe = path.join(contents, 'MacOS', named)
const runtime = path.join(contents, 'MacOS', 'cookrewd')
if (!existsSync(runtime)) fail('Contents/MacOS/cookrewd is there (the daemon\'s Node)')
else pass('Contents/MacOS/cookrewd is there (the daemon\'s Node)')

// Electron's binary links the Electron framework; MyGo's does not.
if (!existsSync(exe)) fail(`Contents/MacOS/${named} is there`)
else {
  const linked = execFileSync('/usr/bin/otool', ['-L', exe], { encoding: 'utf8' })
  if (/Electron Framework|libnode\.\d+\.dylib/.test(linked)) fail(`Contents/MacOS/${named} is the MyGo app, not Electron`, linked)
  else pass(`Contents/MacOS/${named} is the MyGo app, not Electron`)
}

try {
  const { statFile } = await import('@electron/asar')
  const file = statFile(path.join(contents, 'Resources', 'app.asar'), 'out/daemon/index.js')
  if (!file.size) fail('app.asar holds out/daemon/index.js')
  else pass(`app.asar holds out/daemon/index.js (${file.size} bytes)`)
} catch (error) {
  fail('app.asar holds out/daemon/index.js', error)
}

try {
  const principal = execFileSync('/usr/bin/plutil', ['-extract', 'NSPrincipalClass', 'raw', plistFile], { encoding: 'utf8' }).trim()
  if (principal !== 'NSApplication') fail(`NSPrincipalClass is NSApplication (is ${principal})`)
  else pass('NSPrincipalClass is NSApplication')
} catch (error) {
  fail('NSPrincipalClass is NSApplication', error)
}

process.exit(failed)
