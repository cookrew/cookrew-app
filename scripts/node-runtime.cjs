// THE DAEMON'S OWN NODE (P8, after 0.7.1: the Mac bundle drops Electron).
//
// The MyGo app runs cookrewd's JavaScript (out/daemon) on a plain Node, not on
// Electron in node mode: the bundle loses Electron Framework and Chromium's
// resources (274 MB) for one binary. That is safe because the daemon reaches
// Electron only through src/main/daemon/electron-shim.ts, and its one native
// module, node-pty, is N-API: the same pty.node loads in Electron and in Node.
//
// The version is Electron's own Node (42.x carries 24.19.0), so the daemon's
// JavaScript meets the engine it was always tested on. Fetched once from
// nodejs.org, checked against the pinned SHA-256 below (the published
// SHASUMS256.txt for that release), cached, then `strip -x` (local symbols only:
// the napi_* exports node-pty binds to stay) — 121 MB → 97 MB.

const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const NODE_VERSION = '24.19.0'

/** nodejs.org's SHASUMS256.txt for v24.19.0: the darwin tarballs, and linux for the Linux build. */
const SHA256 = {
  arm64: '3f1cf157479c1480352083105e13faf9d008ede98e7e157746b6df940d197b94',
  x64: 'd35e95230f46f6f0751df497c56622c6735e05d5e1fb1630996a005b9d328fe4',
  'linux-arm64': '01443c1e1a29e531ccad5a46fefa6df490d2189c49f7955904aecdbb0fe86fdc',
  'linux-x64': '14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647'
}

/** Where a fetched node is kept: the Mac's Caches, or XDG's on Linux. */
function cacheDir() {
  if (process.env.COOKREW_NODE_CACHE) return process.env.COOKREW_NODE_CACHE
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches') : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache')
  return path.join(base, 'cookrew-node', NODE_VERSION)
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/**
 * The checked, stripped node for one arch ('arm64' | 'x64') of one system ('darwin' |
 * 'linux'), downloading it the first time. The Mac's keeps its cache folder by arch
 * alone, as it always has; Linux's is linux-<arch>.
 */
function nodeFor(arch, platform = 'darwin') {
  const id = platform === 'darwin' ? arch : `${platform}-${arch}`
  const want = SHA256[id]
  if (!want) throw new Error(`no pinned Node for ${platform}-${arch}`)
  const dir = path.join(cacheDir(), id)
  const bin = path.join(dir, 'node')
  if (fs.existsSync(bin)) return bin
  fs.mkdirSync(dir, { recursive: true })
  const name = `node-v${NODE_VERSION}-${platform}-${arch}`
  const tarball = path.join(dir, `${name}.tar.xz`)
  if (!fs.existsSync(tarball) || sha256(tarball) !== want) {
    execFileSync('/usr/bin/curl', ['-sfL', '--retry', '3', '-o', tarball, `https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.xz`], { stdio: 'inherit' })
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

/** The node for electron-builder's arch name; a universal build gets both, joined. */
function daemonNode(arch) {
  if (arch === 'arm64' || arch === 'x64') return nodeFor(arch)
  if (arch !== 'universal') throw new Error(`no daemon Node for ${arch}`)
  const out = path.join(cacheDir(), 'universal', 'node')
  if (!fs.existsSync(out)) {
    fs.mkdirSync(path.dirname(out), { recursive: true })
    execFileSync('/usr/bin/lipo', ['-create', nodeFor('arm64'), nodeFor('x64'), '-output', out])
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', out], { stdio: 'ignore' })
  }
  return out
}

module.exports = { NODE_VERSION, SHA256, daemonNode, nodeFor }
