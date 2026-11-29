import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SHARE_PATCH_FILES_MAX, SHARE_PATCH_MAX, SNAPSHOT_TAG, type ShareFile, type ShareFileStatus, type SharePatchWire } from '../../shared/sandbox-share'
import { git, gitWords, nulList } from './git'

/**
 * WHAT THE SANDBOX CHANGED, AS ONE PATCH (sandbox side, 2026-11-29): the
 * working tree against SNAPSHOT_TAG, commits made since included, new files
 * included, through a scratch index (the sandbox's own index is not touched):
 * `read-tree` the snapshot, `add -A` the folder (ignored new files stay out, so
 * node_modules does not come back), `diff --cached`. Binary as `--binary`, no
 * renames, no external diff or textconv, standard a/ b/ prefixes whatever the
 * config says. The answer is capped at SHARE_PATCH_MAX as JSON.
 */

export type PatchBuild = { readonly ok: true; readonly answer: SharePatchWire } | { readonly ok: false; readonly status: number; readonly why: string }

const TOO_BIG = (max: number): string =>
  `The changes in the sandbox come to more than ${Math.round(max / 1024 / 1024)} MB. Leave generated or large files out of them there (or add them to .gitignore), then ask again.`

const DIFF = ['-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'core.quotePath=true', 'diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/']

const STATUS: Record<string, ShareFileStatus> = { A: 'A', M: 'M', D: 'D', T: 'T' }

/** `--name-status -z` and `--numstat -z`, joined by path. */
export function filesOf(nameStatus: Buffer, numstat: Buffer): ShareFile[] {
  const words = nulList(nameStatus)
  const counts = new Map<string, { adds: number | null; dels: number | null }>()
  for (const record of nulList(numstat)) {
    const [adds, dels, ...rest] = record.split('\t')
    const at = rest.join('\t')
    counts.set(at, { adds: adds === '-' ? null : Number(adds), dels: dels === '-' ? null : Number(dels) })
  }
  const files: ShareFile[] = []
  for (let i = 0; i + 1 < words.length; i += 2) {
    const status = STATUS[words[i] ?? '']
    const at = words[i + 1] ?? ''
    if (!status) continue
    files.push({ path: at, status, ...(counts.get(at) ?? { adds: null, dels: null }) })
  }
  return files
}

/**
 * WHAT AN AGENT'S RUN LEAVES BEHIND, kept out of a patch even when the repo
 * ignores none of it (found end to end 2026-11-29: python3 brought back
 * __pycache__/*.pyc). Pathspec excludes, so a repo's own .gitignore still applies on top.
 */
const JUNK = [':(exclude,glob)**/__pycache__/**', ':(exclude,glob)**/*.pyc', ':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/.DS_Store']

export async function buildSharePatch(dir: string, max: number = SHARE_PATCH_MAX): Promise<PatchBuild> {
  const base = await git({ cwd: dir, args: ['rev-parse', '--verify', '-q', `${SNAPSHOT_TAG}^{commit}`] })
  const sha = base.stdout.toString('utf8').trim()
  if (base.code !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) return { ok: false, status: 404, why: 'This folder holds no shared snapshot.' }
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'cookrew-patch-'))
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') }
    for (const args of [['read-tree', SNAPSHOT_TAG], ['add', '-A', '--', '.', ...JUNK]]) {
      const ran = await git({ cwd: dir, args, env })
      if (ran.code !== 0) return { ok: false, status: 500, why: `The sandbox could not read its changes: ${gitWords(ran)}` }
    }
    const patch = await git({ cwd: dir, args: [...DIFF, '--binary', '--full-index', SNAPSHOT_TAG], env, maxOut: max + 1 })
    if (patch.overflow) return { ok: false, status: 413, why: TOO_BIG(max) }
    const names = await git({ cwd: dir, args: [...DIFF, '--name-status', '-z', SNAPSHOT_TAG], env })
    const numstat = await git({ cwd: dir, args: [...DIFF, '--numstat', '-z', SNAPSHOT_TAG], env })
    if (patch.code !== 0 || names.code !== 0 || numstat.code !== 0) return { ok: false, status: 500, why: `The sandbox could not read its changes: ${gitWords(patch.code !== 0 ? patch : names)}` }
    const files = filesOf(names.stdout, numstat.stdout)
    if (files.length > SHARE_PATCH_FILES_MAX) return { ok: false, status: 413, why: `The sandbox changed more than ${SHARE_PATCH_FILES_MAX} files; that is more than a patch brings back.` }
    const text = patch.stdout.toString('utf8')
    const utf8 = Buffer.from(text, 'utf8').equals(patch.stdout)
    const answer: SharePatchWire = { base: sha, files, patch: utf8 ? text : patch.stdout.toString('base64'), ...(utf8 ? {} : { encoding: 'base64' as const }) }
    if (Buffer.byteLength(JSON.stringify(answer)) > max) return { ok: false, status: 413, why: TOO_BIG(max) }
    return { ok: true, answer }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
