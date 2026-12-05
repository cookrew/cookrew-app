#!/usr/bin/env node
/**
 * THE LINUX MYGO BUILD: the release's Linux asset and what a sandbox template installs
 * at /opt/cookrew (sandbox/template/build.mjs).
 *
 *   npm run dist:linux                    (daemon:build, electron-vite build, then this)
 *   node scripts/dist-linux-mygo.mjs [--arch x64|arm64] [electron-builder args…]
 *
 * On a Linux machine of that arch only: node-pty in node_modules is built where `npm ci`
 * ran, and the folder ships it. electron-builder packs `--linux dir` with asar off, and
 * its afterPack (COOKREW_MYGO=1 → mygo-graft-linux.cjs) puts the MyGo app and a plain
 * node in Electron's place. This then names the folder, checks it (check-mygo-linux.mjs)
 * and archives it:
 *
 *   release/Cookrew-<version>-linux-<arch>/          the folder
 *   release/Cookrew-<version>-linux-<arch>.tar.gz    the asset: that folder, at its top
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkArchiveSize, checkLinuxFolder } from './check-mygo-linux.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RELEASE = path.join(ROOT, 'release')

/** The asset's name for a version and arch: what release-gate.mjs requires and the template takes. */
export const linuxAssetName = (version, arch = 'x64') => `Cookrew-${version}-linux-${arch}.tar.gz`

/** electron-builder's unpacked folder for arch. */
const unpackedDir = (arch) => path.join(RELEASE, arch === 'x64' ? 'linux-unpacked' : `linux-${arch}-unpacked`)

function main(argv) {
  const archAt = argv.indexOf('--arch')
  const arch = archAt >= 0 ? argv[archAt + 1] : 'x64'
  const passed = archAt >= 0 ? argv.filter((_, i) => i !== archAt && i !== archAt + 1) : argv
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`no Linux build for arch ${arch}`)
  if (process.platform !== 'linux' || process.arch !== arch) {
    throw new Error(`the Linux ${arch} build runs on Linux ${arch} only (this is ${process.platform}-${process.arch}): it ships node-pty as npm ci built it here`)
  }
  if (!existsSync(path.join(ROOT, 'out', 'daemon', 'index.js'))) throw new Error('out/daemon/index.js is missing: run `npm run daemon:build` first (npm run dist:linux does)')
  // A version given to electron-builder (-c.extraMetadata.version=…, a preview) names the asset too.
  const given = passed.map((a) => /^-c\.extraMetadata\.version=(.+)$/.exec(a)?.[1]).find(Boolean)
  const version = given ?? JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version

  const unpacked = unpackedDir(arch)
  rmSync(unpacked, { recursive: true, force: true })
  execFileSync(path.join(ROOT, 'node_modules', '.bin', 'electron-builder'), ['--linux', 'dir', `--${arch}`, '--publish', 'never', '-c.linux.asar=false', ...passed], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, COOKREW_MYGO: '1' }
  })

  const name = linuxAssetName(version, arch).replace(/\.tar\.gz$/, '')
  const folder = path.join(RELEASE, name)
  rmSync(folder, { recursive: true, force: true })
  renameSync(unpacked, folder)
  const run = (bin, args) => execFileSync(bin, args, { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 30000 })
  const failed = checkLinuxFolder(folder, { arch, run }).filter((r) => !r.ok)
  if (failed.length > 0) throw new Error(`${folder} is not the MyGo app:\n  ${failed.map((r) => `${r.what}${r.why ? ` (${r.why})` : ''}`).join('\n  ')}`)

  const archive = path.join(RELEASE, linuxAssetName(version, arch))
  rmSync(archive, { force: true })
  // Owned by nobody in particular: the template unpacks it as root.
  execFileSync('tar', ['-czf', archive, '--owner=0', '--group=0', '--numeric-owner', '-C', RELEASE, name], { stdio: 'inherit' })
  const size = checkArchiveSize(statSync(archive).size)
  console.log(`  • ${size.ok ? 'archived' : 'OVER BUDGET'}  ${path.relative(ROOT, archive)}: ${size.what}`)
  if (!size.ok) throw new Error(`${archive}: ${size.what} is false`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`dist:linux failed: ${error?.message ?? error}`)
    process.exit(1)
  }
}
