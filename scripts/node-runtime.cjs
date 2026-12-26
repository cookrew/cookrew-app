// THE DAEMON'S OWN NODE (P8, after 0.7.1: the Mac bundle drops Electron).
//
// The MyGo app runs cookrewd's JavaScript (out/daemon) on a plain Node, not on
// Electron in node mode: the bundle loses Electron Framework and Chromium's
// resources (274 MB) for one binary. That is safe because the daemon reaches
// Electron only through src/main/daemon/electron-shim.ts, and its one native
// module, node-pty, is N-API: the same pty.node loads in Electron and in Node.
//
// The version is Electron's own Node (42.x carries 24.19.0), so the daemon's
// JavaScript meets the engine it was always tested on. Fetched once, checked
// against the pinned SHA-256 below, cached, then `strip -x` (local symbols only:
// the napi_* exports node-pty binds to stay).
//
// THE MACS' AND LINUX x64's ARE OUR OWN BUILD of nodejs.org's source
// (.github/workflows/node-runtime.yml): the same version with English and Chinese
// ICU only, 10 MB less of a download. The rest are nodejs.org's own files;
// Windows' stays theirs because it carries their signature.
//
// THE APPLE SILICON MAC'S IS OUR SECOND BUILD OF IT, made on macos-15. The first, made
// with Xcode 26, closed every descriptor a worker thread had opened once more when the
// thread ended (the workflow says why), and nodejs.org's stood in for it meanwhile.

const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const NODE_VERSION = '24.19.0'

/** What our own build is called: its release is node-runtime-v<version>-<flavor>. */
const FLAVOR = 'icu-en-zh'

/**
 * The Apple silicon Mac's second build has a flavor of its own, so a release and a cache
 * folder of its own: a machine that fetched the first build does not go on using it.
 */
const OWN_FLAVOR = { arm64: 'icu-en-zh-2' }

/** Our own build's tarballs (SHASUMS256.txt on that release). */
const OWN_SHA256 = {
  arm64: '609eee24cc1bcf15ea22e0c2dfd2d4ac372b53a6662551dd83b53d77fd9ae7c6',
  x64: 'c0a21679ba231a256292944bd693d33565bc4b33998f5f3b045e128b0ed34f35',
  'linux-x64': '79ddc4b6998dd9dc8c06a40d8c9fc38154a8342a2a91af9e0e286ab2428d4b08'
}

/** nodejs.org's SHASUMS256.txt for v24.19.0. */
const SHA256 = {
  'linux-arm64': '01443c1e1a29e531ccad5a46fefa6df490d2189c49f7955904aecdbb0fe86fdc',
  'win-x64': '57f71ab3652e797d84acddc79c81cc9ff1c6ddb2a1974cdb83f00fee9bff4c73',
  'win-arm64': '8502f4a50b458d4cc38ed8f2001556c2cd239d464920f74017926ccb1e1c157f'
}

/**
 * node.exe as it comes out of each pinned Windows zip: what a grafted cookrewd.exe must be,
 * byte for byte (scripts/check-mygo-windows.mjs reads it, on any platform).
 */
const NODE_EXE_SHA256 = {
  'win-x64': '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237',
  'win-arm64': '3958e4bb3f2d4ef37c938215dfc65a9d3c9d839b5060fec103bd2345fa78e951'
}

/** Where a fetched node is kept: the Mac's Caches, %LOCALAPPDATA% on Windows, or XDG's on Linux. */
function cacheDir() {
  if (process.env.COOKREW_NODE_CACHE) return process.env.COOKREW_NODE_CACHE
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'cookrew-node', NODE_VERSION)
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches') : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache')
  return path.join(base, 'cookrew-node', NODE_VERSION)
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/** Where one build is fetched from, what its tarball must hash to, and the cache folder that is its alone. */
function sourceOf(arch, platform = 'darwin') {
  const id = platform === 'darwin' ? arch : `${platform}-${arch}`
  const own = OWN_SHA256[id]
  const want = own ?? SHA256[id]
  if (!want) throw new Error(`no pinned Node for ${platform}-${arch}`)
  const flavor = OWN_FLAVOR[id] ?? FLAVOR
  return {
    want,
    from: own
      ? `https://github.com/cookrew/cookrew-app/releases/download/node-runtime-v${NODE_VERSION}-${flavor}`
      : `https://nodejs.org/dist/v${NODE_VERSION}`,
    // Kept apart: a cache may still hold nodejs.org's build of the same version, or an earlier build of ours.
    dir: path.join(cacheDir(), own ? `${id}-${flavor}` : id)
  }
}

/**
 * The checked, stripped node for one arch ('arm64' | 'x64') of one system ('darwin' |
 * 'linux'), downloading it the first time. Each build has a cache
 * folder of its own.
 */
function nodeFor(arch, platform = 'darwin') {
  const { want, from, dir } = sourceOf(arch, platform)
  const bin = path.join(dir, 'node')
  if (fs.existsSync(bin)) return bin
  fs.mkdirSync(dir, { recursive: true })
  const name = `node-v${NODE_VERSION}-${platform}-${arch}`
  const tarball = path.join(dir, `${name}.tar.xz`)
  if (!fs.existsSync(tarball) || sha256(tarball) !== want) {
    execFileSync('/usr/bin/curl', ['-sfL', '--retry', '3', '-o', tarball, `${from}/${name}.tar.xz`], { stdio: 'inherit' })
  }
  const got = sha256(tarball)
  if (got !== want) {
    fs.rmSync(tarball, { force: true })
    throw new Error(`${name}.tar.xz: sha256 ${got}, pinned ${want}`)
  }
  const unpack = fs.mkdtempSync(path.join(dir, 'unpack-'))
  try {
    execFileSync('/usr/bin/tar', ['-xJf', tarball, '-C', unpack, `${name}/bin/node`])
    const raw = path.join(unpack, name, 'bin', 'node')
    // Local symbols only (the napi_* exports node-pty binds to are dynamic and stay).
    // On the Mac strip invalidates Node's own signature, which the bundle's replaces.
    execFileSync('/usr/bin/strip', ['-x', raw], { stdio: ['ignore', 'ignore', 'ignore'] })
    if (platform === 'darwin') execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', raw], { stdio: 'ignore' })
    fs.renameSync(raw, bin)
  } finally {
    fs.rmSync(unpack, { recursive: true, force: true })
  }
  fs.rmSync(tarball, { force: true })
  return bin
}

/**
 * node.exe for one Windows arch ('x64' | 'arm64') and Node's LICENSE (it ships beside it),
 * checked against the pinned zip and node.exe itself, and cached. The zip is opened with
 * electron-builder's own 7za (7zip-bin), which every machine that builds the app has.
 * node.exe keeps its symbols in a .pdb that is not shipped: nothing to strip.
 */
function windowsNode(arch) {
  const id = `win-${arch}`
  if (!SHA256[id]) throw new Error(`no pinned Node for ${id}`)
  const dir = path.join(cacheDir(), id)
  const exe = path.join(dir, 'node.exe')
  const license = path.join(dir, 'LICENSE')
  if (fs.existsSync(exe) && fs.existsSync(license) && sha256(exe) === NODE_EXE_SHA256[id]) return { exe, license }
  fs.mkdirSync(dir, { recursive: true })
  const name = `node-v${NODE_VERSION}-${id}`
  const zip = path.join(dir, `${name}.zip`)
  if (!fs.existsSync(zip) || sha256(zip) !== SHA256[id]) {
    execFileSync(process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl', ['-sfL', '--retry', '3', '-o', zip, `https://nodejs.org/dist/v${NODE_VERSION}/${name}.zip`], { stdio: 'inherit' })
  }
  const got = sha256(zip)
  if (got !== SHA256[id]) {
    fs.rmSync(zip, { force: true })
    throw new Error(`${name}.zip: sha256 ${got}, pinned ${SHA256[id]}`)
  }
  const unpack = fs.mkdtempSync(path.join(dir, 'unpack-'))
  try {
    const { path7za } = require('7zip-bin')
    execFileSync(path7za, ['x', zip, `-o${unpack}`, `${name}/node.exe`, `${name}/LICENSE`, '-y'], { stdio: ['ignore', 'ignore', 'inherit'] })
    const extracted = path.join(unpack, name, 'node.exe')
    const exeSum = sha256(extracted)
    if (exeSum !== NODE_EXE_SHA256[id]) throw new Error(`${name}/node.exe: sha256 ${exeSum}, pinned ${NODE_EXE_SHA256[id]}`)
    fs.renameSync(extracted, exe)
    fs.renameSync(path.join(unpack, name, 'LICENSE'), license)
  } finally {
    fs.rmSync(unpack, { recursive: true, force: true })
  }
  fs.rmSync(zip, { force: true })
  return { exe, license }
}

module.exports = { NODE_VERSION, SHA256, OWN_SHA256, NODE_EXE_SHA256, sourceOf, nodeFor, windowsNode }
