#!/usr/bin/env node
/**
 * Is this folder the Windows MyGo app? (scripts/mygo-graft-windows.cjs lays it out.)
 *
 *   node scripts/check-mygo-windows.mjs release/win-unpacked [--arch x64|arm64] [--version 0.8.0]
 *
 * It must hold:
 *
 *   Cookrew.exe         the MyGo app: a PE for the arch, a Go executable, not Electron
 *   cookrewd.exe        node.exe 24.19.0 for the arch, byte for byte the pinned one
 *   LICENSE.node.txt    Node's license
 *   ghostty-vt.dll      the terminal, for the arch
 *   resources\app\      out\daemon\index.js, package.json cookrew@<version>, node-pty for
 *                       win32-<arch> (no app.asar: a plain node reads none)
 *   (no Electron)       no .pak, locales\, icudtl.dat, V8 snapshots, ffmpeg.dll, GPU DLLs
 *
 * On Windows on the same arch it also runs cookrewd.exe, to ask what it is and to load
 * node-pty (no pty opened). Exit 0 when it is, 1 when not, 2 on a bad argument.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { NODE_VERSION, NODE_EXE_SHA256 } = createRequire(import.meta.url)('./node-runtime.cjs')

/** PE machine types, by electron-builder's arch name. */
const MACHINES = { x64: 0x8664, arm64: 0xaa64 }

/** Files only Electron ships at the top of win-unpacked: any one means Electron is still there. */
export const ELECTRON_FILES = [
  'resources.pak', 'chrome_100_percent.pak', 'chrome_200_percent.pak', 'locales', 'icudtl.dat',
  'snapshot_blob.bin', 'v8_context_snapshot.bin', 'ffmpeg.dll', 'libEGL.dll', 'libGLESv2.dll',
  'd3dcompiler_47.dll', 'vk_swiftshader.dll', 'vulkan-1.dll', 'LICENSES.chromium.html'
]

function head(file, n) {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(n)
    return buf.subarray(0, readSync(fd, buf, 0, n, 0))
  } finally {
    closeSync(fd)
  }
}

/** The arch a PE file is for ('x64' | 'arm64' | 'other'), or null when it is no PE. */
export function peArch(bytes) {
  if (bytes.length < 0x40 || bytes.toString('latin1', 0, 2) !== 'MZ') return null
  const pe = bytes.readUInt32LE(0x3c)
  if (pe + 6 > bytes.length || bytes.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null
  const machine = bytes.readUInt16LE(pe + 4)
  return Object.entries(MACHINES).find(([, m]) => m === machine)?.[0] ?? 'other'
}

/** A Go executable carries its build info under this magic (debug/buildinfo). */
export const isGoBinary = (bytes) => bytes.includes(Buffer.from('\xff Go buildinf:', 'latin1'))

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

/**
 * What holds and what does not, for the folder at dir built for arch at version (version
 * null: not checked): a list of { what, ok, why? }. run executes a program (null when this
 * machine cannot run it).
 */
export function checkWindowsFolder(dir, { arch = 'x64', version = null, run = null } = {}) {
  const out = []
  const check = (what, ok, why) => out.push({ what, ok: Boolean(ok), ...(ok || why === undefined ? {} : { why: String(why) }) })
  const at = (...p) => path.join(dir, ...p)
  const peOf = (rel) => (existsSync(at(rel)) ? peArch(head(at(rel), 4096)) : null)

  const exe = at('Cookrew.exe')
  if (!existsSync(exe)) check('Cookrew.exe is there', false)
  else {
    const bytes = readFileSync(exe)
    check(`Cookrew.exe is a PE for ${arch}`, peArch(bytes) === arch, `it is ${peArch(bytes) ?? 'no PE'}`)
    check('Cookrew.exe is the MyGo app (a Go executable), not Electron', isGoBinary(bytes))
  }
  const electron = ELECTRON_FILES.filter((f) => existsSync(at(f)))
  check('no Electron in the folder', electron.length === 0, electron.join(', '))
  const runtime = at('cookrewd.exe')
  check(`cookrewd.exe is node.exe ${NODE_VERSION} win-${arch}, byte for byte`, existsSync(runtime) && sha256(runtime) === NODE_EXE_SHA256[`win-${arch}`], existsSync(runtime) ? `sha256 ${sha256(runtime)}` : 'missing')
  check("Node's license ships beside it", existsSync(at('LICENSE.node.txt')))
  check(`ghostty-vt.dll is there, for ${arch}`, peOf('ghostty-vt.dll') === arch, `it is ${peOf('ghostty-vt.dll') ?? 'missing or no PE'}`)
  const entry = at('resources', 'app', 'out', 'daemon', 'index.js')
  check('resources\\app holds out\\daemon\\index.js', existsSync(entry) && statSync(entry).size > 0)
  check('no app.asar beside resources\\app (one app, not two)', !existsSync(at('resources', 'app.asar')))
  const pkgFile = at('resources', 'app', 'package.json')
  const pkg = existsSync(pkgFile) ? JSON.parse(readFileSync(pkgFile, 'utf8')) : {}
  check(`resources\\app\\package.json says cookrew${version ? `@${version}` : ''} (the app reads its version there)`, pkg.name === 'cookrew' && (version === null || pkg.version === version), `it says ${pkg.name}@${pkg.version}`)
  const pty = at('resources', 'app', 'node_modules', 'node-pty')
  const ptyNode = ['build/Release/pty.node', `prebuilds/win32-${arch}/pty.node`].map((p) => path.join(pty, p)).find((p) => existsSync(p))
  check(`node-pty for win32-${arch} is there`, ptyNode && peArch(head(ptyNode, 4096)) === arch, ptyNode ? `${ptyNode}: ${peArch(head(ptyNode, 4096))}` : 'no pty.node')
  const prebuilds = path.join(pty, 'prebuilds')
  const foreign = existsSync(prebuilds) ? readdirSync(prebuilds).filter((d) => d !== `win32-${arch}`) : []
  check("no other system's node-pty prebuilds", foreign.length === 0, foreign.join(', '))

  if (run) {
    try {
      const said = JSON.parse(run(runtime, ['-p', 'JSON.stringify({ node: process.version, electron: process.versions.electron ?? null })']))
      check(`cookrewd.exe runs as node v${NODE_VERSION}, not Electron`, said.electron === null && said.node === `v${NODE_VERSION}`, `it says node ${said.node}, electron ${said.electron}`)
    } catch (error) {
      check(`cookrewd.exe runs as node v${NODE_VERSION}, not Electron`, false, error)
    }
    try {
      run(runtime, ['-e', `require(${JSON.stringify(pty)})`])
      check("cookrewd.exe loads the folder's node-pty", true)
    } catch (error) {
      check("cookrewd.exe loads the folder's node-pty", false, error)
    }
  }
  return out
}

function main(argv) {
  const dir = argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'))
  const flag = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : undefined)
  const arch = flag('--arch') ?? 'x64'
  if (!dir || !MACHINES[arch]) {
    console.error('usage: check-mygo-windows.mjs <win-unpacked> [--arch x64|arm64] [--version x.y.z]')
    return 2
  }
  const here = process.platform === 'win32' && process.arch === arch
  const run = here ? (bin, args) => execFileSync(bin, args, { env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }, encoding: 'utf8', timeout: 30000 }) : null
  const results = checkWindowsFolder(path.resolve(dir), { arch, version: flag('--version') ?? null, run })
  for (const r of results) {
    console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.what}`)
    if (!r.ok && r.why) console.log(`        ${r.why.split('\n').slice(0, 3).join('\n        ')}`)
  }
  if (!run) console.log(`  (cookrewd.exe not run: this machine is ${process.platform}-${process.arch})`)
  return results.every((r) => r.ok) ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
