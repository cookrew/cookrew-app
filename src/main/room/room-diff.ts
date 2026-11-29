import { execFile } from 'node:child_process'
import { ROOM_DIFF_MAX } from '../../shared/room'

/**
 * WHAT THE AGENT CHANGED (S6 Diff tab): `git diff` of the room's workspace
 * folder, then the names of files git does not track yet. Text, capped at
 * 1 MB; the client draws it as text and nothing else. A folder that is no git
 * repository says so in one line.
 */

export interface RoomDiff {
  readonly text: string
  readonly truncated: boolean
}

export type GitRun = (args: readonly string[], cwd: string) => Promise<string>

const GIT_TIMEOUT_MS = 10_000

/** `git <args>` in `cwd`, its output, read no further than the cap (and a little to know it was cut). */
export const runGit: GitRun = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: ROOM_DIFF_MAX + 64 * 1024, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' } }, (error, stdout) => {
      // Past maxBuffer node stops reading and errors with what it had: that is a cut diff, not a failure.
      if (error && !(typeof stdout === 'string' && stdout.length > 0 && /maxBuffer/i.test(error.message))) reject(error)
      else resolve(stdout)
    })
  })

export async function roomDiff(dir: string, git: GitRun = runGit): Promise<RoomDiff> {
  let diff: string
  try {
    diff = await git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD', '--'], dir).catch(() => git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--'], dir))
  } catch {
    return { text: 'This workspace is not a git repository yet, so there is no diff to show.', truncated: false }
  }
  const untracked = await git(['ls-files', '--others', '--exclude-standard', '-z'], dir).catch(() => '')
  const names = untracked.split('\0').filter((one) => one !== '')
  const tail = names.length > 0 ? `\n# Untracked files\n${names.map((one) => `#   ${one}`).join('\n')}\n` : ''
  const whole = diff.trim() === '' && tail === '' ? 'No changes.' : `${diff}${tail}`
  const bytes = Buffer.byteLength(whole, 'utf8')
  if (bytes <= ROOM_DIFF_MAX) return { text: whole, truncated: false }
  return { text: Buffer.from(whole, 'utf8').subarray(0, ROOM_DIFF_MAX).toString('utf8'), truncated: true }
}
