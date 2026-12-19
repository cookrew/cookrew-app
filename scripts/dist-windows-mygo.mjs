#!/usr/bin/env node
/**
 * COOKREW FOR WINDOWS ON MYGO (W6, native/WINDOWS.md; 0.8.0): `npm run dist:win`.
 *
 *   node scripts/dist-windows-mygo.mjs [electron-builder args…]     e.g. --x64 --publish never
 *
 * The same electron-builder config and targets as the Electron build (NSIS installer and the
 * portable exe), the same appId, productName and install directory, so the last Electron
 * build's electron-updater installs this one like any update, with:
 *
 *   COOKREW_MYGO_WINDOWS=1   afterPack grafts the MyGo app (scripts/mygo-graft-windows.cjs):
 *                            Cookrew.exe is MyGo, cookrewd.exe is Node 24.19.0, no Electron
 *   -c.win.asar=false        a plain node reads no asar: resources\app is a folder
 *   -c.nsis.include=…        the uninstaller forgets the app's cookrew:// and cookrew-machine://
 *                            keys that still name this install (resources/nsis/mygo-uninstall.nsh)
 *
 * There is no Electron Windows app any more (it loaded the React renderer, gone 2026-12-20).
 * Runs `npm run daemon:build` and `electron-vite build` first, as the Electron build did.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const windows = process.platform === 'win32'
const step = (cmd, args, env = process.env) => {
  const run = spawnSync(windows ? `${cmd}.cmd` : cmd, args, { cwd: root, stdio: 'inherit', env, shell: windows })
  if (run.status !== 0) process.exit(run.status ?? 1)
}

step('npm', ['run', 'daemon:build'])
// The page its LAN server hands a phone (out/lan-page, mobile-server.ts).
step('npm', ['run', 'lan:build'])
step('npx', ['electron-vite', 'build'])
step('npx', ['electron-builder', '--win', '-c.win.asar=false', '-c.nsis.include=resources/nsis/mygo-uninstall.nsh', ...process.argv.slice(2)], {
  ...process.env,
  COOKREW_MYGO_WINDOWS: '1'
})
