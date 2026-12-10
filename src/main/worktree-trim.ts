import { execFile } from 'node:child_process'
import { lstatSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { parseWorktreeList } from './lanes'

/**
 * GIVING BACK THE DISK OF WORKTREES WHOSE WORK IS ALREADY ON THE BASE BRANCH.
 *
 * Agents work in linked worktrees (lanes, and the ones they cut themselves),
 * and nothing ever ends one. Measured 2026-12-10: 233 worktrees in one repo,
 * 49 GB, about 1 GB each and almost all of it node_modules — the disk filled
 * to zero bytes within minutes of 36 GB being freed by hand.
 *
 * What this takes is only what can be rebuilt: the `node_modules` directory of
 * a linked worktree whose HEAD is already contained in the base branch, whose
 * tree is clean, and that nobody has touched for `idleMs`. The worktree, its
 * branch and its ignored files (notes, .env, docs/) all stay — removing a
 * worktree is the owner's decision, not a sweep's. `git worktree prune` drops
 * the records of worktrees whose directories are already gone.
 *
 * Every check fails closed: a git call that errors keeps the worktree.
 */

export interface TrimGit {
  /** `git <args>` in cwd; resolves trimmed stdout, rejects on a non-zero exit. */
  run(cwd: string, args: string[]): Promise<string>
}

export interface TrimDeps {
  git: TrimGit
  /** Newest mtime among the paths that say someone worked here; null when unreadable. */
  touchedAt?: (worktree: string, gitDir: string) => number | null
  /** True when `dir` is a real directory (never a symlink to a shared one). */
  isRealDir?: (dir: string) => boolean
  remove?: (dir: string) => void
  /** Working directories of running processes; a worktree holding one is in use. */
  processCwds?: () => Promise<string[]>
}

export interface TrimResult {
  trimmed: string[]
  kept: number
}

export const TRIM_IDLE_MS = 3 * 24 * 60 * 60 * 1000

function defaultTouchedAt(worktree: string, gitDir: string): number | null {
  // The index moves on every add/commit/checkout, HEAD on every commit, and
  // the directory itself when a file is created at its top.
  let newest: number | null = null
  for (const file of [path.join(gitDir, 'index'), path.join(gitDir, 'HEAD'), worktree]) {
    try {
      newest = Math.max(newest ?? 0, statSync(file).mtimeMs)
    } catch {
      return null
    }
  }
  return newest
}

/** Every process's cwd, from one `lsof -d cwd`. A failed look throws: nothing is trimmed. */
async function defaultProcessCwds(): Promise<string[]> {
  const { stdout } = await promisify(execFile)('lsof', ['-n', '-d', 'cwd', '-Fn'], {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 20_000
  }).catch((error: { stdout?: string; code?: unknown }) => {
    // lsof exits 1 when some processes could not be read; what it did read is still an answer.
    if (error.code === 1 && typeof error.stdout === 'string' && error.stdout !== '') return { stdout: error.stdout }
    throw error
  })
  return stdout
    .split('\n')
    .filter((line) => line.startsWith('n/'))
    .map((line) => line.slice(1))
}

const inside = (dir: string, root: string): boolean => {
  const rel = path.relative(root, dir)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function defaultIsRealDir(dir: string): boolean {
  try {
    const stat = lstatSync(dir)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/** The ref linked worktrees are measured against: the main tree's upstream, else its branch. */
async function baseRef(git: TrimGit, main: string): Promise<string | null> {
  const upstream = await git.run(main, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']).catch(() => null)
  if (upstream) return upstream
  const branch = await git.run(main, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => null)
  return branch && branch !== 'HEAD' ? branch : null
}

/**
 * On the base: HEAD is an ancestor of it, or — a lane rebased before it
 * landed — every commit of HEAD's has an equal patch there (`git cherry`
 * prints no '+'). A squash merge is neither and is kept.
 */
async function onBase(git: TrimGit, worktree: string, head: string, base: string): Promise<boolean> {
  const ancestor = await git.run(worktree, ['merge-base', '--is-ancestor', head, base]).then(
    () => true,
    () => false
  )
  if (ancestor) return true
  const cherry = await git.run(worktree, ['cherry', base, head]).catch(() => null)
  return cherry !== null && !cherry.split('\n').some((line) => line.startsWith('+'))
}

async function trimmable(git: TrimGit, worktree: string, head: string, base: string): Promise<boolean> {
  if (!(await onBase(git, worktree, head, base))) return false
  const status = await git.run(worktree, ['status', '--porcelain']).catch(() => null)
  return status === ''
}

/** Trim one repository's idle, merged, clean worktrees. `main` is its main tree. */
export async function trimRepoWorktrees(main: string, now: number, deps: TrimDeps, idleMs = TRIM_IDLE_MS): Promise<TrimResult> {
  const { git } = deps
  const touchedAt = deps.touchedAt ?? defaultTouchedAt
  const isRealDir = deps.isRealDir ?? defaultIsRealDir
  const remove = deps.remove ?? ((dir: string) => rmSync(dir, { recursive: true, force: true }))
  const result: TrimResult = { trimmed: [], kept: 0 }
  await git.run(main, ['worktree', 'prune']).catch(() => undefined)
  const base = await baseRef(git, main)
  if (base === null) return result
  let listing: string
  let busy: string[]
  try {
    listing = await git.run(main, ['worktree', 'list', '--porcelain'])
    busy = await (deps.processCwds ?? defaultProcessCwds)()
  } catch {
    return result
  }
  for (const worktree of parseWorktreeList(listing)) {
    if (path.resolve(worktree.path) === path.resolve(main)) continue
    const modules = path.join(worktree.path, 'node_modules')
    if (!isRealDir(modules)) continue
    if (busy.some((cwd) => inside(cwd, worktree.path))) {
      result.kept += 1
      continue
    }
    const gitDir = await git.run(worktree.path, ['rev-parse', '--absolute-git-dir']).catch(() => null)
    const touched = gitDir === null ? null : touchedAt(worktree.path, gitDir)
    if (touched === null || now - touched < idleMs || !(await trimmable(git, worktree.path, worktree.head, base))) {
      result.kept += 1
      continue
    }
    try {
      remove(modules)
      result.trimmed.push(worktree.path)
    } catch {
      result.kept += 1
    }
  }
  return result
}

/** The distinct main trees of the repositories these directories belong to. */
export async function mainTreesOf(git: TrimGit, dirs: Iterable<string>): Promise<string[]> {
  const mains = new Set<string>()
  for (const dir of new Set(dirs)) {
    const common = await git.run(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => null)
    if (common && path.basename(common) === '.git') mains.add(path.dirname(path.normalize(common)))
  }
  return [...mains]
}
