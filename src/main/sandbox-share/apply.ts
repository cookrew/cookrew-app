import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ShareApplyAnswer } from '../../shared/sandbox-share'
import { git, gitWords, nulList } from './git'
import { checkPatch, type PatchCheck } from './patch-check'
import { insideRoot } from './safe-path'
import { NOT_GIT, repoPlace, withWorkingIndex, workingTree, type RepoPlace } from './work-tree'

/**
 * A SANDBOX'S CHANGES, APPLIED TO THE OWNER'S WORKSPACE (2026-11-29). Checked
 * first (patch-check.ts). Then `git apply --check`, and `git apply` when that
 * passes: never `git am`, nothing that commits or runs a hook.
 *
 * When it does not apply as it is and the owner's files have changed since the
 * share (their tree differs from the one recorded then), a three-way merge is
 * tried in a scratch copy of the index: the owner's own index is not touched,
 * so an unstaged edit is no obstacle. Clean, and only then, the merged files
 * are written out (`checkout-index`, those paths only) and the ones it deletes
 * are removed. Conflicts: nothing is written, and the files are named.
 */

export interface ApplyInput {
  /** The workspace folder. */
  readonly dir: string
  /** The working tree's hash recorded at the share; null when none was. */
  readonly baseTree: string | null
  readonly prefix: string
  readonly patch: Buffer
}

const CONFLICT_LINES = [/^U (.+)$/, /^Applied patch to '(.+)' with conflicts\.$/]

/** The files git named as conflicted, under the workspace folder. */
export function conflictsOf(words: string, prefix: string): string[] {
  const found = words.split('\n').flatMap((line) => {
    const hit = CONFLICT_LINES.map((re) => re.exec(line.trim())?.[1]).find((one) => one !== undefined)
    return hit === undefined ? [] : [hit.startsWith(prefix) ? hit.slice(prefix.length) : hit]
  })
  return [...new Set(found)]
}

/** What the (scratch) index tracks under the workspace folder, by path from the repository's top. */
async function trackedIn(dir: string, env: Record<string, string>): Promise<Set<string> | null> {
  const listed = await git({ cwd: dir, args: ['ls-files', '-z', '--full-name'], env })
  return listed.code === 0 ? new Set(nulList(listed.stdout)) : null
}

/** The merged files from the scratch index into the working tree; the deleted ones removed. */
async function writeMerged(dir: string, place: RepoPlace, env: Record<string, string>, touched: readonly string[]): Promise<boolean> {
  const present = await trackedIn(dir, env)
  if (present === null) return false
  const writes = touched.filter((one) => present.has(one))
  if (writes.length > 0) {
    const out = await git({ cwd: place.top, args: ['checkout-index', '-f', '-z', '--stdin'], env, input: Buffer.from(`${writes.join('\0')}\0`) })
    if (out.code !== 0) return false
  }
  for (const gone of touched.filter((one) => !present.has(one))) {
    const target = removable(place.top, gone)
    if (target !== null) rmSync(target, { force: true })
  }
  return true
}

/** A file the merge deleted, if it is there and reached through no link out of the repository: its path. */
function removable(top: string, relative: string): string | null {
  const target = insideRoot(top, relative)
  if (target === null) return null
  try {
    const root = realpathSync(top)
    const parent = realpathSync(path.dirname(target))
    if (parent !== root && !parent.startsWith(`${root}${path.sep}`)) return null
    return lstatSync(target).isDirectory() ? null : target
  } catch {
    return null
  }
}

/** Untracked files in the way of the patch's new ones. */
async function untrackedInTheWay(dir: string, place: RepoPlace, env: Record<string, string>, touched: readonly string[]): Promise<string[]> {
  const tracked = (await trackedIn(dir, env)) ?? new Set<string>()
  return touched.filter((one) => {
    if (tracked.has(one)) return false
    const target = insideRoot(place.top, one)
    try {
      return target !== null && lstatSync(target) !== null
    } catch {
      return false
    }
  })
}

async function threeWay(input: ApplyInput, place: RepoPlace, patchFile: string, dirArgs: readonly string[], touched: readonly string[], files: number): Promise<ShareApplyAnswer> {
  const answer = await withWorkingIndex(input.dir, async (env): Promise<ShareApplyAnswer> => {
    const inTheWay = await untrackedInTheWay(input.dir, place, env, touched)
    if (inTheWay.length > 0) return { ok: false, why: 'Files the changes add are in your workspace already, untracked. Move them away first.', conflicts: inTheWay.map((one) => one.slice(place.prefix.length)) }
    const merged = await git({ cwd: place.top, args: ['apply', '--cached', '--3way', ...dirArgs, patchFile], env })
    if (merged.code !== 0) {
      const conflicts = conflictsOf(`${merged.stdout.toString('utf8')}\n${merged.stderr}`, place.prefix)
      return conflicts.length > 0
        ? { ok: false, why: 'Your files changed since the share, and the changes conflict with yours. Nothing was applied.', conflicts }
        : { ok: false, why: `The changes do not apply to your files, even merged: ${gitWords(merged)}` }
    }
    if (!(await writeMerged(input.dir, place, env, touched))) return { ok: false, why: 'The merged files could not be written. Check the workspace with git status.' }
    return { ok: true, how: '3way', files }
  })
  return answer ?? { ok: false, why: 'Git could not read your workspace’s files just now. Try again.' }
}

/** The checks alone, for the review: the owner's git's own file list, or why it is refused. */
export async function inspectPatch(patch: Buffer): Promise<PatchCheck> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'cookrew-review-'))
  try {
    const patchFile = path.join(scratch, 'changes.patch')
    writeFileSync(patchFile, patch, { mode: 0o600 })
    return await checkPatch(patch.toString('utf8'), patchFile, scratch)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function applySharePatch(input: ApplyInput): Promise<ShareApplyAnswer> {
  const place = await repoPlace(input.dir)
  if (place === null) return { ok: false, why: NOT_GIT }
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'cookrew-apply-'))
  try {
    const patchFile = path.join(scratch, 'changes.patch')
    writeFileSync(patchFile, input.patch, { mode: 0o600 })
    const checked = await checkPatch(input.patch.toString('utf8'), patchFile, scratch)
    if (!checked.ok) return checked
    const dirArgs = place.prefix === '' ? [] : [`--directory=${place.prefix.replace(/\/$/, '')}`]
    const plain = await git({ cwd: place.top, args: ['apply', '--check', ...dirArgs, patchFile] })
    if (plain.code === 0) {
      const applied = await git({ cwd: place.top, args: ['apply', ...dirArgs, patchFile] })
      return applied.code === 0 ? { ok: true, how: 'clean', files: checked.files.length } : { ok: false, why: `The changes could not be applied: ${gitWords(applied)}` }
    }
    const now = await workingTree(input.dir, place)
    const changed = input.baseTree === null || now !== input.baseTree || place.prefix !== input.prefix
    if (!changed) return { ok: false, why: `The changes do not apply to your files: ${gitWords(plain)}` }
    const touched = checked.paths.map((one) => `${place.prefix}${one}`)
    return await threeWay(input, place, patchFile, dirArgs, touched, checked.files.length)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
