// THE LOGIN SHELL'S PATH IS READ IN A SESSION OF ITS OWN. An interactive shell takes
// the terminal it finds. Asked by a program that ran as a background job of a terminal,
// zsh made itself that terminal's foreground: the terminal's own shell read end-of-file
// and left, and the job with it (a pseudo terminal, 2026-12-29; bash did not). The read
// was an `execFile`, which does not pass `detached` on. These hold it as a spawn that
// leads its own group, ends with what it started, and reads the end of what was said.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readLoginShellDirs } from '../src/main/preflight'

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A stand-in for the login shell: a script handed `-ilc` and what to run, as the real one is. */
function shellOf(body: (out: string) => string): { shell: string; out: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-shell-'))
  made.push(dir)
  const out = path.join(dir, 'out')
  const shell = path.join(dir, 'shell')
  writeFileSync(shell, `#!/bin/sh\n${body(out)}\n`)
  chmodSync(shell, 0o755)
  return { shell, out }
}

const numbers = (file: string): number[] => readFileSync(file, 'utf8').trim().split(/\s+/).map(Number)
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** What the real shell is asked, run with a PATH of the test's. */
const ANSWER = `PATH=/one:/two exec /bin/sh -c "$2"`

describe.skipIf(process.platform === 'win32')('the login shell asked for its PATH', () => {
  it('leads a process group of its own', async () => {
    const { shell, out } = shellOf((file) => `echo "$$ $(ps -o pgid= -p $$)" > '${file}'\n${ANSWER}`)
    expect(await readLoginShellDirs(10_000, shell)).toEqual(['/one', '/two'])
    const [pid, group] = numbers(out)
    expect(group).toBe(pid)
  })

  it('is ended at the budget with what it started', async () => {
    const { shell, out } = shellOf((file) => `sleep 60 &\necho "$$ $!" > '${file}'\nwait`)
    const began = Date.now()
    expect(await readLoginShellDirs(1500, shell)).toEqual([])
    expect(Date.now() - began).toBeLessThan(8000)
    const pids = numbers(out)
    expect(pids).toHaveLength(2)
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 4000, interval: 50 })
  })

  it('is read to its last line, after start files that say a great deal', async () => {
    const { shell } = shellOf(() => `head -c 3000000 /dev/zero | tr '\\0' 'x'\n${ANSWER}`)
    expect(await readLoginShellDirs(10_000, shell)).toEqual(['/one', '/two'])
  })

  it('answers nothing of a shell that is not there', async () => {
    expect(await readLoginShellDirs(10_000, path.join(tmpdir(), 'cookrew-no-such-shell'))).toEqual([])
  })
})
