// WHAT MUST HOLD BEFORE A RELEASE GOES OUT (.github/workflows/release.yml).
//
//   node scripts/release-gate.mjs tag <tag>         the tag names package.json's version
//   node scripts/release-gate.mjs branch <tag>      the tag is a merge of dev into main
//   node scripts/release-gate.mjs assets <tag>      the draft holds everything an app needs
//   node scripts/release-gate.mjs assets <tag> --linux   and the Linux MyGo build too
//   node scripts/release-gate.mjs prerelease <tag>  exits 0 for a tag with a suffix
//   node scripts/release-gate.mjs latest <tag>      exits 0 when no newer release is published
//
// Publishing puts a build in front of every running app, so a wrong version or a
// missing feed file has to stop here rather than be found by users.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/

/** Why this tag cannot release this package; null when it can. */
export function tagProblem(tag, version) {
  const named = TAG.exec(tag)?.[1]
  if (named === undefined) return `${tag} is not a version tag like v1.2.3`
  return named === version ? null : `${tag} names ${named}, but package.json says ${version}`
}

export const isPrerelease = (tag) => tag.includes('-')

/**
 * Why the tagged commit cannot be packaged; null when it can. A release is built
 * from main only, and only from a commit that merged dev into it (owner,
 * 2026-11-16): a tag on a branch, on a direct push to main, or on a merge of
 * anything but dev ships code that never went through dev.
 */
export function branchProblem({ tag, onMain, parents, mergedFromDev }) {
  if (!onMain) return `${tag} is not on main: a release is built from main only`
  if (parents.length !== 2) return `${tag} is not a merge commit: a release is a merge of dev into main`
  return mergedFromDev ? null : `${tag} merges a branch other than dev into main`
}

function isAncestor(commit, ref) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, ref], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function branchFacts(tag) {
  const [head, ...parents] = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { encoding: 'utf8' }).trim().split(/\s+/)
  // ON main's own line, not merely reachable from it: every dev commit is an
  // ancestor of main once merged, and a merge INTO dev would pass as one of main's.
  const mainLine = execFileSync('git', ['rev-list', '--first-parent', 'origin/main'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')
  return {
    tag,
    onMain: mainLine.includes(head),
    parents,
    mergedFromDev: parents.length === 2 && isAncestor(parents[1], 'origin/dev')
  }
}

/**
 * What the updater reads, then what people download. With linux, the Linux MyGo build
 * too (scripts/dist-linux-mygo.mjs): what a sandbox template installs. Asked for by the
 * workflow that builds it, so a workflow without that job still releases.
 */
const required = (version, { linux = false } = {}) => [
  'latest-mac.yml',
  'latest.yml',
  `Cookrew-${version}-arm64-mac.zip`,
  `Cookrew-${version}-arm64.dmg`,
  // Intel: electron-builder leaves x64 unmarked.
  `Cookrew-${version}-mac.zip`,
  `Cookrew-${version}.dmg`,
  `Cookrew-${version}-windows-preview-x64.exe`,
  ...(linux ? [`Cookrew-${version}-linux-x64.tar.gz`] : [])
]

export const missingAssets = (names, version, options = {}) => required(version, options).filter((name) => !names.includes(name))

const PLAIN = /^v(\d+)\.(\d+)\.(\d+)$/

/**
 * The newest published plain release newer than `tag`, or null when `tag` may
 * be Latest. Runs finish out of order when releases are minutes apart: on
 * 2026-11-30 v0.6.94 finished after v0.6.95 and took Latest back.
 */
export function newerRelease(tag, published) {
  const parts = (name) => PLAIN.exec(name)?.slice(1).map(Number) ?? null
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  const own = parts(tag)
  if (own === null) return null
  let best = null
  for (const name of published) {
    const p = parts(name)
    if (p !== null && cmp(p, own) > 0 && (best === null || cmp(p, parts(best)) > 0)) best = name
  }
  return best
}

function fail(message) {
  console.error(`::error::${message}`)
  process.exit(1)
}

function main([command, tag = '', ...flags]) {
  if (command === 'prerelease') process.exit(isPrerelease(tag) ? 0 : 1)
  if (command === 'latest') {
    const raw = execFileSync('gh', ['release', 'list', '--exclude-drafts', '--exclude-pre-releases', '--limit', '100', '--json', 'tagName'], { encoding: 'utf8' })
    const newer = newerRelease(tag, JSON.parse(raw).map((release) => release.tagName))
    if (newer !== null) console.log(`::notice::${newer} is already published, so ${tag} does not become Latest`)
    process.exit(newer === null ? 0 : 1)
  }
  if (command === 'branch') {
    const problem = branchProblem(branchFacts(tag))
    if (problem !== null) fail(problem)
    return
  }
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const problem = tagProblem(tag, version)
  if (problem !== null) fail(problem)
  if (command === 'tag') return
  if (command !== 'assets') fail(`unknown command ${command}`)
  const raw = execFileSync('gh', ['release', 'view', tag, '--json', 'assets'], { encoding: 'utf8' })
  const missing = missingAssets(JSON.parse(raw).assets.map((asset) => asset.name), version, { linux: flags.includes('--linux') })
  if (missing.length > 0) fail(`${tag} is missing ${missing.join(', ')}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
