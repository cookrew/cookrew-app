#!/usr/bin/env node
/**
 * Is this bundle the MyGo app? (P8: 0.7.0 moves the window off Electron.)
 *
 *   node scripts/check-mygo-bundle.mjs release/mac-arm64/Cookrew.app
 *
 * The bundle electron-builder makes must hold, after scripts/mygo-graft.cjs:
 *
 *   Contents/MacOS/Cookrew       the MyGo app — a Go binary, not Electron's
 *   Contents/MacOS/cookrewd      the daemon's runtime: a plain node, the version
 *                                scripts/node-runtime.cjs pins — not Electron
 *   Contents/Resources/app/      the app unpacked, with out/daemon/index.js, out/lan-page, and a
 *                                node-pty that cookrewd loads
 *   Contents/Frameworks          no Electron Framework (nothing in the bundle runs it)
 *   Info.plist                   NSPrincipalClass NSApplication (Electron's AtomApplication
 *                                is not a class of the MyGo binary)
 *
 * COOKREW_DAEMON_RUNTIME=electron checks the fallback instead (cookrewd the Electron
 * binary, the app in Resources/app or, as 0.7.x shipped, app.asar).
 *
 * Exit 0 when it is, 1 when not, 2 on a bad argument. What this Mac could not start is said
 * in the job's summary and handed on as the step's output `unstarted`. Launches nothing but cookrewd
 * itself, to ask what it is and to load node-pty (no pty is opened).
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/** The Node the graft puts in the bundle (scripts/node-runtime.cjs). */
const { NODE_VERSION } = createRequire(import.meta.url)('./node-runtime.cjs')

const app = process.argv[2] && path.resolve(process.argv[2])
if (!app) {
  console.error('usage: check-mygo-bundle.mjs <Cookrew.app>')
  process.exit(2)
}
const contents = path.join(app, 'Contents')
let failed = 0
const notRun = []
const pass = (what) => console.log(`  PASS  ${what}`)
const fail = (what, why) => {
  console.log(`  FAIL  ${what}`)
  if (why) console.log(`        ${String(why).split('\n').slice(0, 3).join('\n        ')}`)
  failed = 1
}

/** The archs of a Mach-O file; [] when it is none. */
function bundleArchs(file) {
  try {
    return execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/)
  } catch {
    return ['?']
  }
}
/** The machine's own chip, whatever this process is translated from. */
function appleSilicon() {
  try {
    return execFileSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === '1'
  } catch {
    return false // an Intel Mac does not know the name
  }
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

if (process.env.COOKREW_DAEMON_RUNTIME === 'electron') {
  const folder = path.join(contents, 'Resources', 'app', 'out', 'daemon', 'index.js')
  if (existsSync(folder)) pass(`Resources/app holds out/daemon/index.js (${statSync(folder).size} bytes)`)
  else try {
    const { statFile } = await import('@electron/asar')
    const file = statFile(path.join(contents, 'Resources', 'app.asar'), 'out/daemon/index.js')
    if (!file.size) fail('app.asar holds out/daemon/index.js')
    else pass(`app.asar holds out/daemon/index.js (${file.size} bytes)`)
  } catch (error) {
    fail('app.asar holds out/daemon/index.js', error)
  }
} else {
  const frameworks = path.join(contents, 'Frameworks')
  const electron = existsSync(frameworks) ? readdirSync(frameworks).filter((f) => /^Electron|Helper/.test(f)) : []
  if (electron.length) fail('no Electron Framework in the bundle', electron.join(', '))
  else pass('no Electron Framework in the bundle')
  // An Intel Mac (the release's second try) cannot start an arm64 program; the other way round Rosetta does.
  const foreign = bundleArchs(runtime).every((arch) => arch === 'arm64') && !appleSilicon()
  const unrun = (what) => {
    notRun.push(what)
    console.log(`  ----  ${what}: NOT RUN, an Intel Mac cannot start it`)
  }
  // The runtime, asked: a plain node says no Electron version. Its environment is
  // emptied of what would make it something else.
  // Three minutes: the Intel bundle's node runs under Rosetta on an arm64 runner, and its
  // first start waits for Rosetta to translate 97 MB (0.8.26: ETIMEDOUT at 30 s, then fine).
  const asked = { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 180000 }
  if (foreign) unrun('Contents/MacOS/cookrewd is node, not Electron')
  else try {
    const said = JSON.parse(execFileSync(runtime, ['-p', 'JSON.stringify({ node: process.version, electron: process.versions.electron ?? null, modules: process.versions.modules })'], asked))
    if (said.electron !== null) fail('Contents/MacOS/cookrewd is node, not Electron', `it says Electron ${said.electron}`)
    else if (said.node !== `v${NODE_VERSION}`) fail(`Contents/MacOS/cookrewd is node v${NODE_VERSION}`, `it says ${said.node}`)
    else pass(`Contents/MacOS/cookrewd is node ${said.node} (ABI ${said.modules}, pinned v${NODE_VERSION}), not Electron`)
  } catch (error) {
    fail('Contents/MacOS/cookrewd is node, not Electron', error)
  }
  const root = path.join(contents, 'Resources', 'app')
  const entry = path.join(root, 'out', 'daemon', 'index.js')
  if (!existsSync(entry)) fail('Resources/app holds out/daemon/index.js')
  else pass(`Resources/app holds out/daemon/index.js (${statSync(entry).size} bytes)`)
  if (existsSync(path.join(contents, 'Resources', 'app.asar'))) fail('no app.asar beside Resources/app (one app, not two)')
  // The page its LAN server hands a phone (scripts/lan-page-build.mjs); the React renderer is gone.
  const lanPage = path.join(root, 'out', 'lan-page')
  // Its wasm parts ship brotli-packed only (console-wasm.mjs · lan); a raw part is 8 MB of download for nothing.
  const wasmFiles = existsSync(path.join(lanPage, 'assets', 'wasm')) ? readdirSync(path.join(lanPage, 'assets', 'wasm')) : []
  const lanWasm = wasmFiles.filter((f) => f.endsWith('.wasm.br'))
  const rawWasm = wasmFiles.filter((f) => f.endsWith('.wasm'))
  if (!existsSync(path.join(lanPage, 'index.html')) || lanWasm.length === 0) fail('Resources/app holds out/lan-page (index.html and its brotli-packed wasm parts)')
  else if (rawWasm.length > 0) fail(`out/lan-page ships ${rawWasm.length} raw wasm part(s) beside the packed ones`)
  else pass(`Resources/app holds out/lan-page (${lanWasm.length} brotli-packed wasm parts)`)
  if (existsSync(path.join(root, 'out', 'renderer'))) fail('no out/renderer in the bundle (the React renderer is gone)')
  if (foreign) unrun('cookrewd loads the bundle\'s node-pty')
  else try {
    execFileSync(runtime, ['-e', `require(${JSON.stringify(path.join(root, 'node_modules', 'node-pty'))})`], asked)
    pass('cookrewd loads the bundle\'s node-pty')
  } catch (error) {
    fail('cookrewd loads the bundle\'s node-pty', error)
  }
  // npm ships node-pty's prebuilt spawn-helper without its execute bit; a Mac
  // bundle runs the prebuild, and every pty would fail (mygo-graft.cjs · pruneApp).
  const pty = path.join(root, 'node_modules', 'node-pty')
  const helpers = ['build/Release', ...(existsSync(path.join(pty, 'prebuilds')) ? readdirSync(path.join(pty, 'prebuilds')).map((d) => `prebuilds/${d}`) : [])]
    .map((d) => path.join(pty, d, 'spawn-helper'))
    .filter((f) => existsSync(f))
  const stuck = helpers.filter((f) => (statSync(f).mode & 0o111) === 0)
  if (stuck.length) fail('node-pty\'s spawn-helper is executable', stuck.map((f) => path.relative(pty, f)).join(', '))
  else pass(`node-pty's spawn-helper is executable (${helpers.length})`)
}

// No Mach-O anywhere in the bundle lacks the bundle's own arch: macOS 27 warns that an
// Apple silicon app holding an Intel-only part will stop working (Rosetta's end), and
// 0.8.27-0.8.33 shipped node-pty's darwin-x64 prebuild in the arm64 bundle.
{
  const want = existsSync(exe) ? execFileSync('/usr/bin/lipo', ['-archs', exe], { encoding: 'utf8' }).trim().split(/\s+/) : []
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []))
  const foreign = walk(contents).filter((f) => {
    const head = Buffer.alloc(4)
    const fd = openSync(f, 'r')
    try {
      if (readSync(fd, head, 0, 4, 0) < 4) return false
    } finally {
      closeSync(fd)
    }
    if (![0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(head.readUInt32BE(0))) return false
    try {
      const archs = execFileSync('/usr/bin/lipo', ['-archs', f], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/)
      return !want.every((a) => archs.includes(a))
    } catch {
      return false // a Java class file shares the fat magic; lipo refuses it
    }
  })
  if (foreign.length) fail(`every Mach-O in the bundle runs on ${want.join(', ')}`, foreign.map((f) => path.relative(contents, f)).join('\n'))
  else pass(`every Mach-O in the bundle runs on ${want.join(', ')}`)
}

// Every binary loads on the oldest macOS the bundle claims, in the bundle's own arch:
// 0.8.23's app was linked for the runner's macOS 26 and older Macs refused to open it,
// and an Intel bundle with an arm64-only helper would lose that helper there.
const version = (v) => v.split('.').map(Number).reduce((n, part, i) => n + (part || 0) * 100 ** (2 - i), 0)
const floor = execFileSync('/usr/bin/plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', plistFile], { encoding: 'utf8' }).trim()
const appArchs = existsSync(exe) ? execFileSync('/usr/bin/lipo', ['-archs', exe], { encoding: 'utf8' }).trim().split(/\s+/) : []
const resources = path.join(contents, 'Resources')
const binaries = [
  ...readdirSync(path.join(contents, 'MacOS')).map((f) => path.join(contents, 'MacOS', f)),
  ...readdirSync(resources).filter((f) => /^cr-|\.dylib$/.test(f)).map((f) => path.join(resources, f))
].filter((f) => statSync(f).isFile())
for (const file of binaries) {
  const name = path.relative(contents, file)
  let load
  try {
    load = execFileSync('/usr/bin/otool', ['-arch', 'all', '-l', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  } catch {
    continue // not Mach-O
  }
  // LC_BUILD_VERSION's minos, or an old LC_VERSION_MIN_MACOSX's version (not a tool's).
  const minos = load.split(/^Load command/m).flatMap((cmd) => {
    const m = /cmd LC_BUILD_VERSION[\s\S]*?^\s*minos (\S+)/m.exec(cmd) ?? /cmd LC_VERSION_MIN_MACOSX[\s\S]*?^\s*version (\S+)/m.exec(cmd)
    return m ? [m[1]] : []
  })
  // The SDK it was linked with: AppKit draws a window's title bar and buttons by it, so a
  // build on another image is another look (0.8.315, made on macOS 15: 15.5, not 26.5).
  const sdks = [...new Set([...load.matchAll(/cmd LC_BUILD_VERSION[\s\S]*?^\s*sdk (\S+)/gm)].map((m) => m[1]))].join(', ')
  const newest = minos.sort((a, b) => version(b) - version(a))[0]
  if (newest && version(newest) > version(floor)) fail(`${name} loads on macOS ${floor}`, `it is built for macOS ${newest}`)
  else pass(`${name} loads on macOS ${floor} (built for ${newest ?? 'any'}, SDK ${sdks || 'not said'})`)
  const archs = execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/)
  const missing = appArchs.filter((a) => !archs.includes(a))
  if (missing.length) fail(`${name} runs on ${appArchs.join(', ')}`, `it holds ${archs.join(', ')}`)
}

try {
  const principal =execFileSync('/usr/bin/plutil', ['-extract', 'NSPrincipalClass', 'raw', plistFile], { encoding: 'utf8' }).trim()
  if (principal !== 'NSApplication') fail(`NSPrincipalClass is NSApplication (is ${principal})`)
  else pass('NSPrincipalClass is NSApplication')
} catch (error) {
  fail('NSPrincipalClass is NSApplication', error)
}

// Loud, where a release is read: a green job that skipped a check looks like one that ran it.
if (notRun.length > 0) {
  const line = `Nothing has started the ${appArchs.join(' and ')} Mac app of this build: it was made on an Intel Mac, which cannot. Not run: ${notRun.join('; ')}.`
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${line}` : `  ----  ${line}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**NOT RUN.** ${line}\n`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `unstarted=${line}\n`)
}

process.exit(failed)
