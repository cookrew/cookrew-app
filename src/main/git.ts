// Git awareness for workspace directories. Every git call uses execFile with
// an ARG ARRAY (never a shell string) so directory paths and branch names
// can't be interpreted — no shell, no interpolation. Results are cached with
// a short TTL and coalesced per directory, so card renders and dir panels can
// ask freely without ever blocking a PTY spawn.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { GitInfo } from '../shared/model'

/** How long a gitInfo result is served from cache before a re-query. */
const CACHE_TTL_MS = 4000
/** Hard ceiling on a single git call so a wedged repo can't hang the app. */
const GIT_TIMEOUT_MS = 4000

const NOT_A_REPO: GitInfo = {
  isRepo: false,
  root: null,
  branch: null,
  dirty: false,
  ahead: 0,
  behind: 0
}

interface CacheEntry {
  at: number
  pending: Promise<GitInfo>
  /** The newest answer there is: `pending`'s once it settled, until then the one before it (glance reads it). */
  settled?: GitInfo
}

/** Run `git <args>` in cwd with no shell; resolve stdout or reject on error. */
export function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error)
        else resolve(stdout.toString().trim())
      }
    )
  })
}

/** Parse `git status -sb` porcelain's header for ahead/behind counts. */
export function parseAheadBehind(statusBranchLine: string): { ahead: number; behind: number } {
  const ahead = /ahead (\d+)/.exec(statusBranchLine)
  const behind = /behind (\d+)/.exec(statusBranchLine)
  return {
    ahead: ahead ? Number(ahead[1]) : 0,
    behind: behind ? Number(behind[1]) : 0
  }
}

/**
 * The branch in `git status -sb` porcelain's header, null when detached or with
 * no commit yet: those say it in words ("HEAD (no branch)", "No commits yet on
 * main"), and a branch name holds neither a space nor "..".
 */
export function parseBranch(statusBranchLine: string): string | null {
  const name = statusBranchLine.replace(/^## /, '').split('...')[0].replace(/ \[.*$/, '')
  return name === '' || name.includes(' ') ? null : name
}

/** Is there a `.git` here or above? Without one git would only say no, for the price of a process. */
function mayBeRepo(dir: string): boolean {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return true
    if (at === path.dirname(at)) return false
  }
}

/** Two processes, side by side, for a folder in a repo; none for any other. */
async function queryGit(dir: string): Promise<GitInfo> {
  if (!mayBeRepo(dir)) return NOT_A_REPO
  const [top, status] = await Promise.allSettled([
    git(dir, ['rev-parse', '--show-toplevel']),
    git(dir, ['status', '-sb', '--porcelain=v1'])
  ])
  // Not a git repo (or git missing) — the common, non-error case.
  if (top.status === 'rejected') return NOT_A_REPO
  const root = top.value
  if (status.status === 'rejected') return { ...NOT_A_REPO, isRepo: true, root, error: gitErrorMessage(status.reason) }
  const lines = status.value.split('\n')
  const header = lines.find((l) => l.startsWith('##')) ?? ''
  const dirty = lines.some((l) => l.length > 0 && !l.startsWith('##'))
  return { isRepo: true, root, branch: parseBranch(header), dirty, ...parseAheadBehind(header) }
}

function gitErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class GitInfoCache {
  private cache = new Map<string, CacheEntry>()
  /** Folders glance() found past the TTL, and when. */
  private due = new Map<string, number>()
  private refreshing = false

  constructor(private query: (dir: string) => Promise<GitInfo> = queryGit) {}

  /** Cached gitInfo for a directory; coalesces concurrent callers. */
  info(dir: string, now = Date.now()): Promise<GitInfo> {
    const hit = this.cache.get(dir)
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.pending
    const pending = this.query(dir).catch((error) => ({
      ...NOT_A_REPO,
      error: gitErrorMessage(error)
    }))
    const entry: CacheEntry = { at: now, pending, settled: hit?.settled }
    this.cache.set(dir, entry)
    void pending.then((info) => {
      entry.settled = info
    })
    return pending
  }

  /**
   * The last known answer AT ONCE, asked again behind it when it is past the TTL.
   * Waits only for a directory never answered for, or invalidated. For the
   * canvas routes: a chip a poll late is nothing, and every open waiting
   * 100-400 ms on a dozen `git status` was not. Whoever ACTS on the answer
   * (`cookrew git`, a fork, a lane) asks info().
   *
   * The refreshes go one folder at a time, after the answer is out: STARTING a
   * process holds the main thread for about 4 ms, whoever waits for its end.
   */
  glance(dir: string, now = Date.now()): Promise<GitInfo> {
    const hit = this.cache.get(dir)
    if (hit?.settled === undefined) return this.info(dir, now)
    if (now - hit.at >= CACHE_TTL_MS) {
      this.due.set(dir, now)
      void this.refreshDue()
    }
    return Promise.resolve(hit.settled)
  }

  private async refreshDue(): Promise<void> {
    if (this.refreshing) return
    this.refreshing = true
    try {
      for (const [dir, now] of this.due) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        this.due.delete(dir)
        await this.info(dir, now)
      }
    } finally {
      this.refreshing = false
    }
  }

  /** Drop a directory's cached result (e.g. after a worktree add). */
  invalidate(dir: string): void {
    this.cache.delete(dir)
  }
}

/** One-shot gitInfo without caching — for CLI/tests. */
export function gitInfo(dir: string): Promise<GitInfo> {
  return queryGit(dir)
}

/**
 * Create a git worktree for `branch` at `worktreePath`, based off the repo in
 * `repoDir`. Returns the created path on success. Never throws for the
 * caller's flow — resolves { ok:false, error } so team fork can fall back to
 * in-place instead of aborting the whole fork.
 */
export async function addWorktree(
  repoDir: string,
  worktreePath: string,
  branch: string
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  try {
    // -b creates the branch; if it exists, retry attaching without -b.
    await git(repoDir, ['worktree', 'add', '-b', branch, worktreePath]).catch(() =>
      git(repoDir, ['worktree', 'add', worktreePath, branch])
    )
    return { ok: true, path: worktreePath }
  } catch (error) {
    return { ok: false, error: gitErrorMessage(error) }
  }
}

/**
 * The lanes module's git: the same no-shell runner, plus a way to pass a gate
 * command in a lane. A landing may wait on a typecheck, so the gate gets a
 * long ceiling of its own; the git calls keep the short one.
 */
export const GATE_TIMEOUT_MS = 10 * 60_000

/**
 * How a gate command starts. On Windows npm is npm.cmd: execFile cannot find it
 * by its bare name, and Node starts a .cmd only through cmd.exe
 * (CVE-2024-27980), so every repo gate (`npm run <script>`) failed there and
 * no lane could land. Every other command starts as given, with no shell.
 */
export function gateLaunch(command: string, platform: NodeJS.Platform = process.platform): { file: string; shell: boolean } {
  return platform === 'win32' && command === 'npm' ? { file: 'npm.cmd', shell: true } : { file: command, shell: false }
}

export function laneGit(): import('./lanes').LaneGit {
  return {
    run: git,
    exec: (cwd, command, args) =>
      new Promise((resolve) => {
        const launch = gateLaunch(command)
        execFile(
          launch.file,
          args,
          { cwd, timeout: GATE_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024, shell: launch.shell },
          (error, stdout, stderr) => resolve({ code: error ? 1 : 0, output: `${stdout}${stderr}` })
        )
      })
  }
}
