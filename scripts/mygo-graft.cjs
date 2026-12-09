// THE MYGO APP IN ELECTRON'S BUNDLE (P8: the release moves off Electron).
//
// electron-builder still makes Cookrew.app: the same appId, signing team,
// entitlements, designated requirement and notarization, so TCC grants, the
// keychain item and ~/Library/Application Support/cookrew carry over, and an
// Electron build's Squirrel update installs this one like any other. Between
// packing and signing (afterPack) this swaps what the bundle runs:
//
//   Contents/MacOS/Cookrew     the MyGo app (`go tool mygo build`, native/)
//   Contents/MacOS/cookrewd    the daemon's Node: a plain node (node-runtime.cjs,
//                              Electron's own Node version; node-pty is N-API)
//   Contents/Resources/app/    out/daemon, node_modules (electron-builder.yml's
//                              mac.asar: false — a plain node reads no asar)
//   Contents/Resources/        + what the MyGo build ships there (libghostty-vt)
//   Contents/Frameworks        gone: Electron Framework, its helpers, Chromium
//
// COOKREW_DAEMON_RUNTIME=electron keeps Electron as the runtime instead (its
// binary renamed to cookrewd, Frameworks kept): the fallback while the plain Node
// is new. native/core/daemon · BundleOf reads that, and 0.7.x's app.asar too.
//
// native/core/daemon · Bundle finds them so. The MyGo build takes its version
// and identifier from this build (package.json, or -c.extraMetadata.version for
// a preview), written into native/mygo.json for the build and put back after,
// so the window's app and the bundle never disagree.
//
// COOKREW_MYGO=0 leaves the Electron app as it was (a fallback build; it needs
// -c.mac.asar=true, as its fuses load only an asar).

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const NATIVE = path.join(ROOT, 'native')
const RUNTIME = 'cookrewd'
/** The macOS the MyGo app is linked for: MyGo's own floor, under the bundle's (electron-builder.yml · mac.minimumSystemVersion). */
const MACOS_FLOOR = '12.0'

/** electron-builder's Arch to MyGo's -platform. */
const PLATFORMS = { arm64: 'darwin/arm64', x64: 'darwin/amd64', universal: 'darwin/universal' }

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...opts })
const plist = (file, args) => run('/usr/bin/plutil', [...args, file])

/** A side copy: it must never claim cookrew:// (the app in use's links and updates are its own). */
const isSide = (identifier) => identifier.endsWith('.side')

/** The URL types a plist declares; [] when it has none. */
function urlTypes(file) {
  try {
    return JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleURLTypes', 'json', '-o', '-', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  } catch {
    return []
  }
}

/**
 * The links the MyGo app claims at launch (native/url_schemes.go: mygo.json ·
 * urlSchemes). electron-builder declared only its own (electron-builder.yml ·
 * protocols, which the Electron Windows installer reads too, so it stays as it is),
 * and macOS refuses a scheme the bundle does not declare: 0.7.0–0.7.3 logged "could
 * not take cookrew-machine://" at every start. Each missing one is one more entry,
 * named as MyGo names its own (the identifier).
 */
function declareSchemes(info, identifier) {
  const wanted = JSON.parse(fs.readFileSync(path.join(NATIVE, 'mygo.json'), 'utf8')).urlSchemes ?? []
  const types = urlTypes(info)
  const has = new Set(types.flatMap((t) => t.CFBundleURLSchemes ?? []).map((s) => String(s).toLowerCase()))
  const added = wanted.filter((s) => !has.has(s.toLowerCase())).map((s) => ({ CFBundleURLName: identifier, CFBundleURLSchemes: [s] }))
  if (added.length > 0) plist(info, ['-replace', 'CFBundleURLTypes', '-json', JSON.stringify([...types, ...added])])
  const now = new Set(urlTypes(info).flatMap((t) => t.CFBundleURLSchemes ?? []).map((s) => String(s).toLowerCase()))
  const missing = wanted.filter((s) => !now.has(s.toLowerCase()))
  if (missing.length > 0) throw new Error(`${info} does not declare ${missing.join(', ')}: the app claims them at launch`)
}

/** Builds the MyGo app for platform at version and identifier; returns its .app. */
function buildMyGo(platform, version, identifier, outDir) {
  const config = path.join(NATIVE, 'mygo.json')
  const original = fs.readFileSync(config, 'utf8')
  const parsed = JSON.parse(original)
  const built = { ...parsed, version, identifier }
  // The side copy declares no URL scheme: registering cookrew:// would take the app in
  // use's links (and its updates' install step) away from it.
  if (isSide(identifier)) delete built.urlSchemes
  fs.writeFileSync(config, JSON.stringify(built, null, 2) + '\n')
  try {
    // Ad hoc here: electron-builder signs the whole bundle after this hook.
    // The secrets sealer is the Keychain API (native/keychain_darwin_cgo.go): a
    // build without cgo compiles, runs, and answers "this build has no keychain
    // access" — so darwin is built with cgo, and the binary is checked for it.
    // The deployment target too: left unset, cgo links for the build Mac's own macOS
    // (0.8.23: minos 26.0), and every older Mac refuses the app.
    const env = platform.startsWith('darwin') ? { ...process.env, CGO_ENABLED: '1', MACOSX_DEPLOYMENT_TARGET: MACOS_FLOOR } : process.env
    run('go', ['tool', 'mygo', 'build', '-platform', platform, '-skip-dmg', '-skip-build-command', '-skip-notarize', '-sign', '-', '-o', outDir], { cwd: NATIVE, env })
  } finally {
    fs.writeFileSync(config, original)
  }
  const app = path.join(outDir, platform.replace('/', '-'), 'Cookrew.app')
  const exe = path.join(app, 'Contents', 'MacOS', 'Cookrew')
  if (!fs.existsSync(exe)) throw new Error(`mygo build made no ${app}`)
  if (platform.startsWith('darwin')) {
    const syms = execFileSync('/usr/bin/strings', ['-a', exe], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    if (!syms.includes('SecItemCopyMatching')) {
      throw new Error('the MyGo app was built without the Keychain (cgo): the secrets sealer would be dead')
    }
  }
  return app
}

/** Grafts the MyGo app into the packed bundle at app. */
function graft(app, mygoApp, version, identifier, node, arch) {
  const contents = path.join(app, 'Contents')
  const macos = path.join(contents, 'MacOS')
  // The bundle's own executable, by what its Info.plist calls it: "Cookrew" for the
  // app in use, "Cookrew MyGo" for the side copy.
  const info = path.join(contents, 'Info.plist')
  const exeName = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', info], { encoding: 'utf8' }).trim()
  if (!exeName) throw new Error(`${info} names no CFBundleExecutable`)
  const exe = path.join(macos, exeName)
  const runtime = path.join(macos, RUNTIME)
  if (fs.existsSync(runtime)) throw new Error(`${runtime} is there already: grafted twice?`)
  if (node) {
    fs.rmSync(exe)
    fs.copyFileSync(node, runtime)
    fs.chmodSync(runtime, 0o755)
    pruneApp(path.join(contents, 'Resources', 'app'), arch)
    // Electron Framework, the helper apps, Mantle/ReactiveObjC/Squirrel: nothing here runs them now.
    fs.rmSync(path.join(contents, 'Frameworks'), { recursive: true, force: true })
  } else {
    fs.renameSync(exe, runtime)
  }
  fs.copyFileSync(path.join(mygoApp, 'Contents', 'MacOS', 'Cookrew'), exe)
  fs.chmodSync(exe, 0o755)
  // What the MyGo app reads at App.Path(PathResources): its native libraries and resources.
  const theirs = path.join(mygoApp, 'Contents', 'Resources')
  for (const name of fs.readdirSync(theirs)) {
    if (name === 'AppIcon.icns') continue // the bundle's icon is electron-builder's icon.icns
    const to = path.join(contents, 'Resources', name)
    if (fs.existsSync(to)) continue // ours (icon.png) wins
    fs.cpSync(path.join(theirs, name), to, { recursive: true, verbatimSymlinks: true })
  }
  // An AppKit app of its own: Electron's principal class is not in this binary.
  plist(info, ['-replace', 'NSPrincipalClass', '-string', 'NSApplication'])
  // The side copy declares no cookrew:// either: electron-builder wrote the app in use's
  // CFBundleURLTypes, and LaunchServices would hand it the same links.
  if (isSide(identifier)) {
    try {
      execFileSync('/usr/bin/plutil', ['-remove', 'CFBundleURLTypes', info], { stdio: 'ignore' })
    } catch {
      // the bundle had none: nothing to take away
    }
  } else {
    declareSchemes(info, identifier)
  }
  const shown = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', info], { encoding: 'utf8' }).trim()
  const built = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(mygoApp, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()
  if (shown !== version || built !== version) throw new Error(`versions disagree: bundle ${shown}, MyGo ${built}, package ${version}`)
}

/** electron-builder's arch to lipo's. */
const MACH_ARCH = { arm64: 'arm64', x64: 'x86_64' }

/** The archs of a Mach-O file, as lipo names them. */
const machArchs = (file) => execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/)

/**
 * What no Mac daemon loads, out of Resources/app: node-pty's other platforms and the
 * copy electron-rebuild left under bin/ (its loader reads build/Release, then prebuilds).
 */
function pruneApp(to, arch) {
  const pty = path.join(to, 'node_modules', 'node-pty')
  fs.rmSync(path.join(pty, 'bin'), { recursive: true, force: true })
  // The release builds node-pty once, for the runner's arch, and packs the Intel
  // bundle on an arm64 runner: a build/Release of the other arch goes, so node-pty's
  // loader (build/Release, then prebuilds/darwin-<arch>) takes its own prebuild.
  const built = path.join(pty, 'build', 'Release', 'pty.node')
  if (arch && fs.existsSync(built) && !machArchs(built).includes(MACH_ARCH[arch])) fs.rmSync(path.join(pty, 'build'), { recursive: true, force: true })
  const prebuilds = path.join(pty, 'prebuilds')
  if (!fs.existsSync(prebuilds)) return
  // Only this bundle's own arch: macOS 27 tells people an app holding an Intel-only
  // executable "will not work with a future release of macOS" (Rosetta's end), and
  // from 0.8.27 the Apple silicon bundle carried node-pty's darwin-x64 spawn-helper.
  const own = arch ? `darwin-${arch}` : null
  for (const dir of fs.readdirSync(prebuilds)) {
    if (!dir.startsWith('darwin-') || (own && dir !== own)) fs.rmSync(path.join(prebuilds, dir), { recursive: true, force: true })
    // node-pty's npm package ships spawn-helper without its execute bit: every pty
    // would fail with "posix_spawnp failed" on the Intel bundle, which runs the prebuild.
    else if (fs.existsSync(path.join(prebuilds, dir, 'spawn-helper'))) fs.chmodSync(path.join(prebuilds, dir, 'spawn-helper'), 0o755)
  }
}

/** The x64 bundle's nested entitlements (its Node's V8 needs one more key; see the file). */
const X64_INHERIT = path.join(ROOT, 'resources', 'entitlements.mac.inherit.x64.plist')
let configuredInherit

/**
 * electron-builder has no per-arch entitlements, but signs each arch right after its
 * afterPack, reading entitlementsInherit then: so this picks it per arch, the x64 file
 * for Intel and the configured one, untouched, for arm64.
 */
function chooseInheritFor(packager, arch) {
  const options = packager.platformSpecificBuildOptions
  if (configuredInherit === undefined) configuredInherit = options.entitlementsInherit ?? null
  options.entitlementsInherit = arch === 'x64' ? X64_INHERIT : configuredInherit ?? undefined
}

exports.graft = graft
exports.chooseInheritFor = chooseInheritFor
exports.X64_INHERIT = X64_INHERIT

/** afterPack's MyGo step (after-pack-fuses.cjs runs it after the fuses). */
exports.graftMyGo = async function graftMyGo(context) {
  if (process.env.COOKREW_MYGO === '0') {
    // The Electron app itself: its fuses load only a signed asar, and mac.asar is off
    // for the MyGo bundle — so this build must turn it back on.
    const appDir = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    if (!fs.existsSync(path.join(appDir, 'app.asar'))) throw new Error('COOKREW_MYGO=0 builds the Electron app, which loads only an asar: add -c.mac.asar=true')
    return
  }
  const { Arch } = require('builder-util')
  const arch = Arch[context.arch]
  const platform = PLATFORMS[arch]
  if (!platform) throw new Error(`no MyGo platform for arch ${arch}`)
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  // The bundle's daemon is its app's out/daemon (`npm run daemon:build`): a dist
  // script that skips that build ships an app with no backend, so say so loudly.
  const resources = path.join(app, 'Contents', 'Resources')
  const folder = path.join(resources, 'app', 'out', 'daemon', 'index.js')
  const asar = path.join(resources, 'app.asar')
  const size = fs.existsSync(folder) ? fs.statSync(folder).size : fs.existsSync(asar) ? require('@electron/asar').statFile(asar, 'out/daemon/index.js').size : 0
  if (!size) throw new Error(`${resources} has no app with out/daemon/index.js: run \`npm run daemon:build\` before packaging`)
  const version = context.packager.appInfo.version
  const identifier = context.packager.appInfo.id
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cookrew-mygo-'))
  // The daemon's runtime: a plain node unless the fallback asks for Electron's.
  const node = process.env.COOKREW_DAEMON_RUNTIME === 'electron' ? null : require('./node-runtime.cjs').daemonNode(arch)
  try {
    graft(app, buildMyGo(platform, version, identifier, out), version, identifier, node, arch)
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
  // Apple silicon runs no unsigned code, and a bundle left unsigned (no identity)
  // must still open: sealed ad hoc, which a real identity signs over after this hook.
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app])
  chooseInheritFor(context.packager, arch)
  console.log(`  • grafted MyGo  ${platform} ${version} into ${app} (daemon on ${node ? `node ${require('./node-runtime.cjs').NODE_VERSION}` : 'Electron'})`)
}
