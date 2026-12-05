#!/usr/bin/env node
// Has the code of this commit already passed CI? A release makes three commits
// of code CI has already tested: dev's version bump, main's merge of it, and
// the tag on that merge. Testing them again cost the release its ~8 minutes
// twice over: release.yml's verify ran the suite before the builds (~2 min),
// and the bump's and the merge's CI runs took up to twelve macOS jobs against
// the plan's five, so the release's own Mac build waited behind them.
//
//   GH_TOKEN=... node scripts/release-trust.mjs <tag or sha>
//
// A commit is trusted when another finished run on the very same commit was
// green, or when
//   - it is a version bump, or a merge whose tree is the bump's (main's merge
//     of dev; the tag sits on that merge),
//   - the bump changed only the app's version (package.json, package-lock.json),
//   - ci-verdict.mjs calls the commit before the bump green: the web suite on
//     ubuntu and macOS, the native suite and -race, phone-core.
// Anything else, or any doubt, is "not trusted" and CI or verify tests it as
// always. Writes trusted=true|false to $GITHUB_OUTPUT; exits 0 either way.

import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'

const VERSIONED = new Set(['package.json', 'package-lock.json'])

/** The app's own version taken out, as ci-installed-deps-key reads a lockfile. */
function versionless(file, json) {
  const { version: _v, ...rest } = json
  if (file !== 'package-lock.json' || !rest.packages?.['']) return rest
  const { version: _root, ...root } = rest.packages['']
  return { ...rest, packages: { ...rest.packages, '': root } }
}

/** True when two parsed copies of a versioned file differ in the app's version alone. */
export function onlyVersionChanged(file, before, after) {
  if (!VERSIONED.has(file)) return false
  return JSON.stringify(versionless(file, before)) === JSON.stringify(versionless(file, after))
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const VERDICT = path.join(path.dirname(new URL(import.meta.url).pathname), 'ci-verdict.mjs')

function trust(ref) {
  const tip = git('rev-parse', `${ref}^{commit}`)
  // The same commit already passed in another run (a release gates its tree on
  // gate/<sha>, then lands that commit on dev): nothing to test again.
  try {
    const out = execFileSync(process.execPath, [VERDICT, tip, '--any-green'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    return { trusted: true, why: `this commit already passed CI: ${out.trim()}` }
  } catch {
    // No green run of this exact commit: is it a release's bump of one?
  }
  const parents = git('rev-list', '--parents', '-n', '1', tip).split(' ').slice(1)
  if (parents.length === 0 || parents.length > 2) return { trusted: false, why: 'a root or octopus commit' }
  // A merge counts only when it brought exactly its second parent's tree.
  const bump = parents.length === 2 ? parents[1] : tip
  if (parents.length === 2 && git('rev-parse', `${tip}^{tree}`) !== git('rev-parse', `${bump}^{tree}`)) return { trusted: false, why: 'the merge brought more than the bump' }
  const before = git('rev-parse', `${bump}^`)
  const changed = git('diff', '--name-only', before, bump).split('\n').filter(Boolean)
  if (changed.length === 0) return { trusted: false, why: 'nothing changed: not a bump' }
  for (const file of changed) {
    let a
    let b
    try {
      a = JSON.parse(git('show', `${before}:${file}`))
      b = JSON.parse(git('show', `${bump}:${file}`))
    } catch {
      return { trusted: false, why: `the bump changed ${file}` }
    }
    if (!onlyVersionChanged(file, a, b)) return { trusted: false, why: `the bump changed more than the version in ${file}` }
  }
  const script = path.join(path.dirname(new URL(import.meta.url).pathname), 'ci-verdict.mjs')
  try {
    const out = execFileSync(process.execPath, [script, before, '--wait-min', '0'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    return { trusted: true, why: `CI green on ${before.slice(0, 9)}: ${out.trim()}` }
  } catch (error) {
    return { trusted: false, why: `CI not green on ${before.slice(0, 9)}: ${String(error.stdout ?? '').trim()}` }
  }
}

// Run as a script, not when a test imports onlyVersionChanged.
if (process.argv[1]?.endsWith('release-trust.mjs')) {
  let result
  try {
    result = trust(process.argv[2] ?? process.env.GITHUB_SHA)
  } catch (error) {
    result = { trusted: false, why: error.message }
  }
  process.stdout.write(`release-trust: ${result.trusted ? 'TRUSTED' : 'not trusted'} (${result.why})\n`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `trusted=${result.trusted}\n`)
}
