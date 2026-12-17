#!/usr/bin/env node
/**
 * Cookrew MyGo.app: the same app as Cookrew, built to run BESIDE it (P9 asked, the
 * owner wants one window per account while the change is tested).
 *
 *   npm run dist:mac:side          → release-side/Cookrew-MyGo-<v>-arm64-mac.zip
 *   COOKREW_VERSION=0.7.0-preview.1 npm run dist:mac:side   (a preview number)
 *
 * Same bundle as the release — the same electron-builder config, the same daemon in
 * app.asar, the same graft — with three things changed, and nothing else:
 *
 *   CFBundleIdentifier  dev.cookrew.app.side   what makes it a side copy
 *   productName         Cookrew MyGo           the app, its executable, its name in menus
 *   userData            ~/Library/Application Support/cookrew-side, and its own
 *                       single-instance lock — both by native/connect_desktop.go ·
 *                       sideBundle(), which reads the identifier above
 *
 * So it opens beside /Applications/Cookrew.app, signs in to another account, and neither
 * sees the other's workspaces, first run or keys. It is NOT a release asset: the name of
 * the zip and of its folder keep it out of release/, and it is not notarized or published.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'release-side')
const pkg = JSON.parse((await import('node:fs')).readFileSync(path.join(root, 'package.json'), 'utf8'))
// package.json's version, unless COOKREW_VERSION says otherwise (a preview number, as
// publish preview builds one: 0.7.0-preview.<time>).
const version = process.env.COOKREW_VERSION || pkg.version

const args = [
  'electron-builder',
  '--mac', 'zip', '--arm64',
  '--publish', 'never',
  ...(process.env.COOKREW_VERSION ? [`-c.extraMetadata.version=${process.env.COOKREW_VERSION}`] : []),
  '-c.appId=dev.cookrew.app.side',
  '-c.productName=Cookrew MyGo',
  '-c.mac.extendInfo.CFBundleDisplayName=Cookrew MyGo',
  // The zip says which build it is, and that it is not the release one.
  '-c.mac.artifactName=Cookrew-MyGo-${version}-${arch}-mac.${ext}',
  `-c.directories.output=${out}`
]
console.log(`packing Cookrew MyGo ${version} into ${path.relative(root, out)}/`)
const run = spawnSync('npx', args, { cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'false' } })
if (run.status !== 0) process.exit(run.status ?? 1)

const zip = existsSync(out) ? readdirSync(out).find((f) => /^Cookrew-MyGo-.*\.zip$/.test(f)) : undefined
if (!zip) {
  console.error('no Cookrew-MyGo-*.zip was made')
  process.exit(1)
}
console.log(`
  ${path.join(path.relative(root, out), zip)}
  unpack it anywhere and open Cookrew MyGo.app beside Cookrew: its own account, its own
  userData (~/Library/Application Support/cookrew-side), its own single-instance lock.
  Not a release asset: keep it out of the published release.`)
