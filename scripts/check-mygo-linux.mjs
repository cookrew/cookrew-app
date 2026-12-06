#!/usr/bin/env node
/**
 * Is this folder the Linux MyGo app? (scripts/mygo-graft-linux.cjs lays it out.)
 *
 *   node scripts/check-mygo-linux.mjs release/Cookrew-0.7.8-linux-x64 [--arch x64]
 *   node scripts/check-mygo-linux.mjs release/Cookrew-0.7.8-linux-x64.tar.gz
 *
 * It must hold:
 *
 *   cookrew                    the MyGo app: a Go executable for the arch, not Electron
 *   cookrewd                   a plain node, the version node-runtime.cjs pins
 *   libghostty-vt.so           the terminal, for the arch
 *   resources/app/             out/daemon/index.js and a node-pty built for the arch
 *                              (no app.asar: a plain node reads none)
 *   (no Electron)              no chrome-sandbox, .pak, libffmpeg.so, locales/
 *   (glibc floor)              no native file asks for a newer glibc than the template's base
 *
 * and an archive stays under the size budget below. On a Linux machine of the same
 * arch it also runs cookrewd, to ask what it is and to load node-pty (no pty opened).
 *
 * Exit 0 when it is, 1 when not, 2 on a bad argument.
 */
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { NODE_VERSION } = createRequire(import.meta.url)('./node-runtime.cjs')

/**
 * THE ARCHIVE'S BUDGET. The first build (0.7.7, linux-x64, 2026-12-04) was 75.2 MiB:
 * node 24.19.0 (111 MB unpacked), the MyGo app (25 MB), node_modules and out/. A sandbox
 * template copies it into every VM image, so growth past this is a decision, not an
 * accident: raise it with the reason.
 */
export const LINUX_ARCHIVE_BUDGET_MIB = 120

/**
 * THE GLIBC FLOOR. The archive runs in the sandbox template (sandbox/template/build.mjs,
 * TEMPLATE_BASE) and on any Linux at least that old, so no native file in it may ask
 * for a newer glibc than that base has. A native module asks for the glibc of the
 * machine it was compiled on: on 12-07 the release's ubuntu-latest had become 26.04
 * (2.42) and v0.7.14's node-pty would not load on 24.04 (2.39), while the check, which
 * loaded it on the runner, passed. Raise the two together, with the template.
 */
export const TEMPLATE_BASE = 'ubuntu:24.04'
export const LINUX_GLIBC_FLOOR = '2.39'

/** The newest GLIBC_x.y symbol version an ELF file asks for ('2.42'), or null for none. */
export function glibcNeeded(bytes) {
  let best = null
  for (const [, major, minor] of bytes.toString('latin1').matchAll(/GLIBC_(\d+)\.(\d+)/g)) {
    const v = [Number(major), Number(minor)]
    if (best === null || v[0] > best[0] || (v[0] === best[0] && v[1] > best[1])) best = v
  }
  return best === null ? null : best.join('.')
}

const versionAbove = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  return x[0] > y[0] || (x[0] === y[0] && x[1] > y[1])
}

/** Every native file under dir (*.node, *.so*, and the folder's two executables). */
function nativeFiles(dir) {
  const found = []
  const walk = (sub) => {
    for (const entry of readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = path.join(sub, entry.name)
      if (entry.isDirectory()) walk(rel)
      else if (entry.isFile() && (/\.node$|\.so(\.\d+)*$/.test(entry.name) || ['cookrew', 'cookrewd'].includes(rel))) found.push(rel)
    }
  }
  walk('')
  return found
}

/** ELF e_machine values, by electron-builder's arch name. */
const MACHINES = { x64: 0x3e, arm64: 0xb7 }

/** Files only Electron ships: any one of them means Electron is still in the folder. */
export const ELECTRON_FILES = ['chrome-sandbox', 'chrome_crashpad_handler', 'resources.pak', 'chrome_100_percent.pak', 'libffmpeg.so', 'icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'locales']

/** The first bytes of a file (fewer when it is shorter). */
function head(file, n) {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(n)
    const got = readSync(fd, buf, 0, n, 0)
    return buf.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

/** The arch an ELF file is for ('x64' | 'arm64' | 'other'), or null when it is no ELF. */
export function elfArch(bytes) {
  if (bytes.length < 20 || bytes[0] !== 0x7f || bytes.toString('latin1', 1, 4) !== 'ELF') return null
  // e_machine, after e_ident (16 bytes) and e_type (2): little-endian on both arches.
  const machine = bytes.readUInt16LE(18)
  return Object.entries(MACHINES).find(([, m]) => m === machine)?.[0] ?? 'other'
}

/** A Go executable carries its build info under this magic (debug/buildinfo). */
export const isGoBinary = (bytes) => bytes.includes(Buffer.from('\xff Go buildinf:', 'latin1'))

/**
 * What holds and what does not, for the folder at dir built for arch: a list of
 * { what, ok, why? }. run executes cookrewd (null when this machine cannot run it).
 */
export function checkLinuxFolder(dir, { arch = 'x64', run = null } = {}) {
  const out = []
  const check = (what, ok, why) => out.push({ what, ok: Boolean(ok), ...(ok || why === undefined ? {} : { why: String(why) }) })
  const at = (...p) => path.join(dir, ...p)
  const elfFor = (rel) => (existsSync(at(rel)) ? elfArch(head(at(rel), 64)) : null)

  const exe = at('cookrew')
  if (!existsSync(exe)) check('cookrew is there', false)
  else {
    const bytes = readFileSync(exe)
    check(`cookrew is an ELF executable for ${arch}`, elfArch(bytes) === arch, `it is ${elfArch(bytes) ?? 'no ELF'}`)
    check('cookrew is the MyGo app (a Go executable), not Electron', isGoBinary(bytes))
    // Windows has no execute bit to read (the folder is checked there only in tests).
    check('cookrew may be run', process.platform === 'win32' || (statSync(exe).mode & 0o111) !== 0)
  }
  const electron = ELECTRON_FILES.filter((f) => existsSync(at(f)))
  check('no Electron in the folder', electron.length === 0, electron.join(', '))
  check(`cookrewd is an ELF executable for ${arch}`, elfFor('cookrewd') === arch, `it is ${elfFor('cookrewd') ?? 'missing or no ELF'}`)
  check(`libghostty-vt.so is there, for ${arch}`, elfFor('libghostty-vt.so') === arch, `it is ${elfFor('libghostty-vt.so') ?? 'missing or no ELF'}`)
  const entry = at('resources', 'app', 'out', 'daemon', 'index.js')
  check('resources/app holds out/daemon/index.js', existsSync(entry) && statSync(entry).size > 0)
  check('no app.asar beside resources/app (one app, not two)', !existsSync(at('resources', 'app.asar')))
  const ptyNode = path.join('resources', 'app', 'node_modules', 'node-pty', 'build', 'Release', 'pty.node')
  check(`node-pty is built for ${arch}`, elfFor(ptyNode) === arch, `${ptyNode}: ${elfFor(ptyNode) ?? 'missing or no ELF'}`)
  const prebuilds = at('resources', 'app', 'node_modules', 'node-pty', 'prebuilds')
  const foreign = existsSync(prebuilds) ? readdirSync(prebuilds).filter((d) => !d.startsWith('linux-')) : []
  check("no other system's node-pty prebuilds", foreign.length === 0, foreign.join(', '))
  const tooNew = nativeFiles(dir)
    .map((rel) => ({ rel, needs: elfArch(head(at(rel), 64)) === null ? null : glibcNeeded(readFileSync(at(rel))) }))
    .filter(({ needs }) => needs !== null && versionAbove(needs, LINUX_GLIBC_FLOOR))
  check(
    `every native file runs on glibc ${LINUX_GLIBC_FLOOR} (${TEMPLATE_BASE}, the sandbox template)`,
    tooNew.length === 0,
    tooNew.map(({ rel, needs }) => `${rel} needs ${needs}`).join(', ')
  )

  if (run) {
    try {
      const said = JSON.parse(run(at('cookrewd'), ['-p', 'JSON.stringify({ node: process.version, electron: process.versions.electron ?? null, modules: process.versions.modules })']))
      check(`cookrewd is node v${NODE_VERSION}, not Electron`, said.electron === null && said.node === `v${NODE_VERSION}`, `it says node ${said.node}, electron ${said.electron}`)
    } catch (error) {
      check(`cookrewd is node v${NODE_VERSION}, not Electron`, false, error)
    }
    try {
      run(at('cookrewd'), ['-e', `require(${JSON.stringify(at('resources', 'app', 'node_modules', 'node-pty'))})`])
      check("cookrewd loads the folder's node-pty", true)
    } catch (error) {
      check("cookrewd loads the folder's node-pty", false, error)
    }
  }
  return out
}

/** The archive's size against the budget. */
export function checkArchiveSize(bytes, budgetMiB = LINUX_ARCHIVE_BUDGET_MIB) {
  const mib = bytes / (1024 * 1024)
  return { what: `the archive is ${mib.toFixed(1)} MiB, within ${budgetMiB} MiB`, ok: mib <= budgetMiB }
}

/** This machine can run a binary for arch. */
const runsHere = (arch) => process.platform === 'linux' && process.arch === arch

function main(argv) {
  const target = argv.find((a) => !a.startsWith('--'))
  const archAt = argv.indexOf('--arch')
  const arch = archAt >= 0 ? argv[archAt + 1] : 'x64'
  if (!target || !MACHINES[arch]) {
    console.error('usage: check-mygo-linux.mjs <folder | archive.tar.gz> [--arch x64|arm64]')
    return 2
  }
  const results = []
  let dir = path.resolve(target)
  let unpacked = null
  if (target.endsWith('.tar.gz')) {
    results.push(checkArchiveSize(statSync(dir).size))
    unpacked = mkdtempSync(path.join(tmpdir(), 'check-mygo-linux-'))
    execFileSync('tar', ['-xzf', dir, '-C', unpacked])
    const top = readdirSync(unpacked)
    if (top.length !== 1) {
      console.error(`the archive holds ${top.length} entries at its top, not one folder`)
      rmSync(unpacked, { recursive: true, force: true })
      return 1
    }
    dir = path.join(unpacked, top[0])
  }
  // Its environment emptied of what would make cookrewd something else (NODE_OPTIONS…).
  const run = runsHere(arch) ? (bin, args) => execFileSync(bin, args, { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 30000 }) : null
  try {
    results.push(...checkLinuxFolder(dir, { arch, run }))
  } finally {
    if (unpacked) rmSync(unpacked, { recursive: true, force: true })
  }
  for (const r of results) {
    console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.what}`)
    if (!r.ok && r.why) console.log(`        ${r.why.split('\n').slice(0, 3).join('\n        ')}`)
  }
  if (!run) console.log(`  (cookrewd not run: this machine is ${process.platform}-${process.arch})`)
  return results.every((r) => r.ok) ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
