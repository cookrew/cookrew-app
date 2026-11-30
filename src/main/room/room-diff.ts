import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ROOM_DIFF_MAX } from '../../shared/room'

/**
 * WHAT THE AGENT CHANGED (S6 Diff tab): `git diff` of the room's workspace
 * folder, then the names of files git does not track yet. Text, capped at
 * 1 MB; the client draws it as text and nothing else.
 *
 * THE WORKSPACE AND NOTHING ELSE (security review 2026-11-30). git follows
 * GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY and
 * GIT_ALTERNATE_OBJECT_DIRECTORIES from its environment, a `.git` file's
 * `gitdir:` pointer, and a parent repository found by discovery: each can make
 * a diff of one folder show another repository's files to everyone in the
 * room. So git runs with every GIT_* variable removed, no system or global
 * config, a throwaway HOME, and the repository named explicitly — and only
 * when `<dir>/.git` is a real directory. A `.git` file, or no `.git` at all,
 * is refused: this workspace is not a repository, and no parent's is shown.
 */

export interface RoomDiff {
  readonly text: string
  readonly truncated: boolean
}

export type GitRun = (args: readonly string[], cwd: string) => Promise<string>

const GIT_TIMEOUT_MS = 10_000
const NO_REPO = 'This workspace is not a git repository yet, so there is no diff to show.'

/**
 * The environment git runs in: the process's own, minus every GIT_* variable,
 * with no system or global config to add one back and an empty HOME to read no
 * user config from.
 */
export function scrubGitEnv(base: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) if (!key.startsWith('GIT_')) env[key] = value
  return { ...env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' }
}

/** `git <args>` in `cwd`, its output, read no further than the cap (and a little to know it was cut). */
export const runGit: GitRun = (args, cwd) =>
  new Promise((resolve, reject) => {
    let home: string
    try {
      home = mkdtempSync(path.join(tmpdir(), 'cookrew-git-home-'))
    } catch {
      home = tmpdir()
    }
    execFile('git', args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: ROOM_DIFF_MAX + 64 * 1024, encoding: 'utf8', env: scrubGitEnv(process.env, home) }, (error, stdout) => {
      try {
        rmSync(home, { recursive: true, force: true })
      } catch {
        // A HOME that could not be removed is an empty folder left in tmp.
      }
      // Past maxBuffer node stops reading and errors with what it had: that is a cut diff, not a failure.
      if (error && !(typeof stdout === 'string' && stdout.length > 0 && /maxBuffer/i.test(error.message))) reject(error)
      else resolve(stdout)
    })
  })

/** The repository this workspace is, named explicitly; null when its `.git` is no directory. */
export async function repoArgsOf(dir: string): Promise<string[] | null> {
  const dot = path.join(dir, '.git')
  const stats = await stat(dot).catch(() => null)
  if (stats === null || !stats.isDirectory()) return null
  return ['--git-dir', dot, '--work-tree', dir, '-c', 'core.worktree=' + dir]
}

export async function roomDiff(dir: string, git: GitRun = runGit): Promise<RoomDiff> {
  const repo = await repoArgsOf(dir)
  if (repo === null) return { text: NO_REPO, truncated: false }
  const run = (args: readonly string[]): Promise<string> => git([...repo, '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args], dir)
  let diff: string
  try {
    diff = await run(['diff', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD', '--']).catch(() => run(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--']))
  } catch {
    return { text: NO_REPO, truncated: false }
  }
  const untracked = await run(['ls-files', '--others', '--exclude-standard', '-z']).catch(() => '')
  const names = untracked.split('\0').filter((one) => one !== '')
  const tail = names.length > 0 ? `\n# Untracked files\n${names.map((one) => `#   ${one}`).join('\n')}\n` : ''
  const whole = diff.trim() === '' && tail === '' ? 'No changes.' : `${diff}${tail}`
  const bytes = Buffer.byteLength(whole, 'utf8')
  if (bytes <= ROOM_DIFF_MAX) return { text: whole, truncated: false }
  return { text: Buffer.from(whole, 'utf8').subarray(0, ROOM_DIFF_MAX).toString('utf8'), truncated: true }
}
