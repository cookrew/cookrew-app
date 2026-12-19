// THE MYGO APP ON WINDOWS (W6, native/WINDOWS.md; 0.8.0). electron-builder still packs the
// app (`--win`, asar off) under the same appId, productName and install directory, so the
// last Electron build's electron-updater installs this one like any update. Between packing
// and the targets (afterPack, with COOKREW_MYGO_WINDOWS=1) win-unpacked becomes:
//
//   Cookrew.exe        the MyGo app (`go tool mygo build -platform windows/<arch>`, no cgo)
//   ghostty-vt.dll…    what that build puts beside its exe (its .mygo-files)
//   cookrewd.exe       node.exe 24.19.0 win-<arch> (node-runtime.cjs · windowsNode, pinned)
//   LICENSE.node.txt   Node's license (its own and its bundled libraries')
//   resources\app\     out\daemon and node_modules (a plain node reads no asar); node-pty
//                      keeps build\Release and its win32-<arch> prebuild
//   resources\…        the extraResources the daemon reads at process.resourcesPath
//   (Electron)         gone: its exe, .pak, locales, icudtl.dat, V8 snapshots, ffmpeg, GPU DLLs
//
// native/core/daemon · windowsBundle and src/main/daemon/isolation.ts · bundledResources know
// this folder by cookrewd.exe beside resources\app. resources\app\package.json must say
// cookrew@<this version>: the MyGo app reads its version there on Windows.
//
// Without COOKREW_MYGO_WINDOWS=1 a Windows pack is refused (after-pack-fuses.cjs).
// Written from P8's W6 (d59ba3de, aad40466, 12-03), without its Mac-only prune.

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const NATIVE = path.join(ROOT, 'native')
const EXE = 'Cookrew.exe'
const RUNTIME = 'cookrewd.exe'
const NODE_LICENSE = 'LICENSE.node.txt'

/** electron-builder's Arch to MyGo's -platform. */
const PLATFORMS = { x64: 'windows/amd64', arm64: 'windows/arm64' }

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...opts })

/** The files of the app MyGo's build wrote (.mygo-files, one name a line). */
function mygoFiles(dir) {
  const listed = path.join(dir, '.mygo-files')
  if (!fs.existsSync(listed)) throw new Error(`${dir} has no .mygo-files: not a MyGo Windows build`)
  const files = fs.readFileSync(listed, 'utf8').split(/\r?\n/).map((f) => f.trim()).filter(Boolean)
  if (!files.includes(EXE)) throw new Error(`the MyGo build made no ${EXE} (it lists ${files.join(', ')})`)
  for (const name of files) {
    if (['resources', RUNTIME, NODE_LICENSE].includes(name) || name.includes('/') || name.includes('\\') || name.startsWith('.')) {
      throw new Error(`the MyGo build ships ${name}, which the folder keeps for itself`)
    }
  }
  return files
}

/**
 * Builds the MyGo app for platform at version and identifier into outDir; returns the
 * folder holding it and its files. No installer of MyGo's own: electron-builder makes
 * the NSIS one and the portable exe from the grafted folder.
 */
function buildMyGoWindows(platform, version, identifier, outDir) {
  const config = path.join(NATIVE, 'mygo.json')
  const original = fs.readFileSync(config, 'utf8')
  fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(original), version, identifier }, null, 2) + '\n')
  try {
    // MyGo's Windows backend needs no cgo.
    run('go', ['tool', 'mygo', 'build', '-platform', platform, '-skip-installer', '-skip-build-command', '-o', outDir], {
      cwd: NATIVE,
      env: { ...process.env, CGO_ENABLED: '0' }
    })
  } finally {
    fs.writeFileSync(config, original)
  }
  const dir = path.join(outDir, platform.replace('/', '-'))
  return { dir, files: mygoFiles(dir) }
}

/** What no Windows daemon loads: node-pty's other systems' prebuilds and electron-rebuild's bin/ copy. */
function pruneApp(app, arch) {
  const pty = path.join(app, 'node_modules', 'node-pty')
  fs.rmSync(path.join(pty, 'bin'), { recursive: true, force: true })
  const prebuilds = path.join(pty, 'prebuilds')
  if (fs.existsSync(prebuilds)) for (const dir of fs.readdirSync(prebuilds)) if (dir !== `win32-${arch}`) fs.rmSync(path.join(prebuilds, dir), { recursive: true, force: true })
}

/**
 * Grafts the MyGo build (mygo: { dir, files }) and node ({ exe, license }) into the packed
 * folder dir, for arch, at version: everything electron-builder put beside resources\ is
 * Electron's and goes.
 */
function graftWindows(dir, mygo, node, arch, version) {
  const resources = path.join(dir, 'resources')
  if (fs.existsSync(path.join(resources, 'app.asar'))) throw new Error(`${resources} has app.asar: pack with -c.win.asar=false (a plain node reads no asar)`)
  const entry = path.join(resources, 'app', 'out', 'daemon', 'index.js')
  if (!fs.existsSync(entry)) throw new Error(`${resources} has no app\\out\\daemon\\index.js: run \`npm run daemon:build\` before packaging`)
  const pkgFile = path.join(resources, 'app', 'package.json')
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')) : {}
  if (pkg.name !== 'cookrew' || pkg.version !== version) {
    throw new Error(`${pkgFile} says ${pkg.name}@${pkg.version}: the MyGo app reads its version there, and this build is cookrew@${version}`)
  }
  if (fs.existsSync(path.join(dir, RUNTIME))) throw new Error(`${path.join(dir, RUNTIME)} is there already: grafted twice?`)
  for (const name of fs.readdirSync(dir)) if (name !== 'resources') fs.rmSync(path.join(dir, name), { recursive: true, force: true })
  for (const name of mygo.files) fs.cpSync(path.join(mygo.dir, name), path.join(dir, name), { recursive: true })
  fs.copyFileSync(node.exe, path.join(dir, RUNTIME))
  fs.copyFileSync(node.license, path.join(dir, NODE_LICENSE))
  pruneApp(path.join(resources, 'app'), arch)
}

/** afterPack's Windows step (after-pack-fuses.cjs): nothing unless COOKREW_MYGO_WINDOWS=1. */
async function graftMyGoWindows(context) {
  if (process.env.COOKREW_MYGO_WINDOWS !== '1') return // the Electron app, as every 0.7.x shipped it
  const { Arch } = require('builder-util')
  const arch = Arch[context.arch]
  const platform = PLATFORMS[arch]
  if (!platform) throw new Error(`no MyGo platform for Windows arch ${arch}`)
  const exeName = `${context.packager.appInfo.productFilename}.exe`
  if (exeName !== EXE) throw new Error(`the Windows executable is ${exeName}, not ${EXE}`)
  const version = context.packager.appInfo.version
  const identifier = context.packager.appInfo.id
  const runtime = require('./node-runtime.cjs')
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cookrew-mygo-win-'))
  try {
    graftWindows(context.appOutDir, buildMyGoWindows(platform, version, identifier, out), runtime.windowsNode(arch), arch, version)
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
  console.log(`  • grafted MyGo  ${platform} ${version} into ${context.appOutDir} (daemon on node ${runtime.NODE_VERSION} win-${arch})`)
}

module.exports = { EXE, RUNTIME, NODE_LICENSE, PLATFORMS, graftWindows, graftMyGoWindows, mygoFiles }
