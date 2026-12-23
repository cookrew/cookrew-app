// WHAT A PACKAGE KEEPS OF NODE-PTY (the only package it ships), one rule for the Mac,
// Linux and Windows folders: its loader's JavaScript, its manifest and license, and ONE
// copy of the native files. npm's package also carries the C++ sources, winpty's and
// conpty's trees, the tests, five platforms' prebuilds, and after a rebuild the linker's
// own files (17 MB of .iobj, .ipdb and .lib went into 0.8.262's Windows app).
//
// The loader (lib/utils.js) reads build/Release, then prebuilds/<platform>-<arch>: the
// prebuild is kept only when there is no build/Release to load.

const fs = require('node:fs')
const path = require('node:path')

/** Files the daemon loads or runs, by their path in the package ('/' between names). */
const KEPT = [
  /^(package\.json|LICENSE)$/,
  /^lib\/(?!.*\.test\.js$).*\.js$/,
  /^(build\/Release|prebuilds\/[^/]+)\/(conpty\/)?([^/]+\.(node|dll|exe)|spawn-helper)$/
]

/** Deletes every file under dir that keep(relative) refuses, and the folders left empty. */
function sweep(dir, keep, rel = '') {
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const at = rel ? `${rel}/${entry.name}` : entry.name
    const full = path.join(dir, at)
    if (entry.isDirectory()) {
      sweep(dir, keep, at)
      if (fs.readdirSync(full).length === 0) fs.rmdirSync(full)
    } else if (!keep(at)) fs.rmSync(full)
  }
}

/** Prunes app/node_modules for the one system it runs on: prebuild is 'darwin-arm64', 'linux-x64', 'win32-x64', … */
function pruneNodePty(app, prebuild) {
  const modules = path.join(app, 'node_modules')
  const pty = path.join(modules, 'node-pty')
  if (!fs.existsSync(pty)) return
  const built = fs.existsSync(path.join(pty, 'build', 'Release', 'pty.node'))
  const own = `prebuilds/${prebuild}/`
  sweep(pty, (file) => KEPT.some((rule) => rule.test(file)) && (!file.startsWith('prebuilds/') || (!built && file.startsWith(own))))
  // Headers node-pty is compiled with; nothing loads them.
  fs.rmSync(path.join(modules, 'node-addon-api'), { recursive: true, force: true })
}

module.exports = { pruneNodePty }
