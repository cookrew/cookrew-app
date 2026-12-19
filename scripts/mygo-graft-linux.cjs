// THE MYGO APP IN ELECTRON-BUILDER'S LINUX FOLDER (the Linux build moves off Electron,
// as the Mac's did in P8: scripts/mygo-graft.cjs).
//
// electron-builder still packs the app (`--linux dir`, asar off): the same files,
// production node_modules (node-pty built for this system) and extraResources as every
// other build, under resources/. Between packing and the target (afterPack, with
// COOKREW_MYGO=1) this swaps what the folder runs:
//
//   cookrew             the MyGo app (`go tool mygo build -platform linux/<arch>`, native/)
//   cookrewd            the daemon's Node: a plain node (node-runtime.cjs, linux-<arch>)
//   libghostty-vt.so    + what else the MyGo build ships beside its executable
//   resources/app/      out/daemon, node_modules (a plain node reads no asar)
//   resources/…         the extraResources the daemon reads at process.resourcesPath
//   (Electron)          gone: its binary, chrome-sandbox, Chromium's .pak/.so/locales
//
// native/core/daemon · linuxBundleOf and src/main/daemon/isolation.ts · bundledResources
// know this folder by cookrewd beside resources/app. sandbox/template/start.sh runs
// <folder>/cookrew when it is there.
//
// Without COOKREW_MYGO=1 a Linux pack is refused (after-pack-fuses.cjs): there is no Electron app.

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const NATIVE = path.join(ROOT, 'native')
const RUNTIME = 'cookrewd'
const EXECUTABLE = 'cookrew'

/** electron-builder's Arch to MyGo's -platform. */
const PLATFORMS = { x64: 'linux/amd64', arm64: 'linux/arm64' }

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...opts })

/**
 * Builds the MyGo app for platform at version and identifier into outDir; returns the
 * folder holding it and the list of its files (MyGo's .mygo-files). No packages: the
 * release ships this folder, not MyGo's .deb/.rpm/PKGBUILD.
 */
function buildMyGoLinux(platform, version, identifier, outDir) {
  const config = path.join(NATIVE, 'mygo.json')
  const original = fs.readFileSync(config, 'utf8')
  const parsed = JSON.parse(original)
  const built = { ...parsed, version, identifier, linux: { ...(parsed.linux ?? {}), formats: [] } }
  fs.writeFileSync(config, JSON.stringify(built, null, 2) + '\n')
  try {
    // MyGo's Linux backend is pure Go (purego: GTK through dlopen), no cgo.
    run('go', ['tool', 'mygo', 'build', '-platform', platform, '-o', outDir], { cwd: NATIVE, env: { ...process.env, CGO_ENABLED: '0' } })
  } finally {
    fs.writeFileSync(config, original)
  }
  const dir = path.join(outDir, platform.replace('/', '-'))
  return { dir, files: mygoFiles(dir) }
}

/** The files of the app MyGo's build wrote (.mygo-files, one name a line). */
function mygoFiles(dir) {
  const listed = path.join(dir, '.mygo-files')
  if (!fs.existsSync(listed)) throw new Error(`${dir} has no .mygo-files: not a MyGo Linux build`)
  const files = fs.readFileSync(listed, 'utf8').split('\n').map((f) => f.trim()).filter(Boolean)
  if (!files.includes(EXECUTABLE)) throw new Error(`the MyGo build made no ${EXECUTABLE} (it lists ${files.join(', ')})`)
  for (const name of files) {
    if (name === 'resources' || name === RUNTIME || name.includes('/') || name.startsWith('.')) throw new Error(`the MyGo build ships ${name}, which the folder keeps for itself`)
  }
  return files
}

/**
 * What no Linux daemon loads, out of resources/app: node-pty's other systems' prebuilds
 * and the copy electron-rebuild left under bin/ (its loader reads build/Release first).
 */
function pruneApp(app) {
  const pty = path.join(app, 'node_modules', 'node-pty')
  fs.rmSync(path.join(pty, 'bin'), { recursive: true, force: true })
  const prebuilds = path.join(pty, 'prebuilds')
  if (fs.existsSync(prebuilds)) for (const dir of fs.readdirSync(prebuilds)) if (!dir.startsWith('linux-')) fs.rmSync(path.join(prebuilds, dir), { recursive: true, force: true })
}

/**
 * Grafts the MyGo build (mygo: { dir, files }) and node into the packed folder at
 * appOutDir: everything electron-builder put beside resources/ is Electron's and goes.
 */
function graftLinux(appOutDir, mygo, node) {
  const resources = path.join(appOutDir, 'resources')
  const entry = path.join(resources, 'app', 'out', 'daemon', 'index.js')
  if (!fs.existsSync(entry)) {
    const asar = fs.existsSync(path.join(resources, 'app.asar'))
    throw new Error(`${resources} has no app/out/daemon/index.js${asar ? ' (it has app.asar: pack with -c.linux.asar=false)' : ': run `npm run daemon:build` before packaging'}`)
  }
  if (fs.existsSync(path.join(appOutDir, RUNTIME))) throw new Error(`${path.join(appOutDir, RUNTIME)} is there already: grafted twice?`)
  for (const name of fs.readdirSync(appOutDir)) {
    if (name !== 'resources') fs.rmSync(path.join(appOutDir, name), { recursive: true, force: true })
  }
  for (const name of mygo.files) {
    fs.cpSync(path.join(mygo.dir, name), path.join(appOutDir, name), { recursive: true, verbatimSymlinks: true })
  }
  fs.chmodSync(path.join(appOutDir, EXECUTABLE), 0o755)
  fs.copyFileSync(node, path.join(appOutDir, RUNTIME))
  fs.chmodSync(path.join(appOutDir, RUNTIME), 0o755)
  pruneApp(path.join(resources, 'app'))
}

/** afterPack's Linux MyGo step (after-pack-fuses.cjs runs it with COOKREW_MYGO=1). */
async function graftMyGoLinux(context) {
  const { Arch } = require('builder-util')
  const arch = Arch[context.arch]
  const platform = PLATFORMS[arch]
  if (!platform) throw new Error(`no MyGo Linux platform for arch ${arch}`)
  if (context.packager.executableName !== EXECUTABLE) {
    // start.sh, the desktop entry and the bundle lookup all name it so.
    throw new Error(`the Linux executable is ${context.packager.executableName}, not ${EXECUTABLE}`)
  }
  const version = context.packager.appInfo.version
  const identifier = context.packager.appInfo.id
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cookrew-mygo-linux-'))
  const node = require('./node-runtime.cjs').nodeFor(arch, 'linux')
  try {
    graftLinux(context.appOutDir, buildMyGoLinux(platform, version, identifier, out), node)
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
  console.log(`  • grafted MyGo  ${platform} ${version} into ${context.appOutDir} (daemon on node ${require('./node-runtime.cjs').NODE_VERSION})`)
}

module.exports = { EXECUTABLE, RUNTIME, PLATFORMS, graftLinux, graftMyGoLinux, mygoFiles }
