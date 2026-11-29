import { spawn } from 'node:child_process'

/**
 * GIT, RUN FOR A SHARE (2026-11-29). Arguments as an array, never a shell. The
 * inherited GIT_* variables are dropped so a caller's index or work tree never
 * leaks in, prompts are off, and hooks point nowhere: nothing a share does
 * runs a hook, on either side.
 */

export interface GitRun {
  readonly cwd: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  /** Written to git's stdin, then closed. */
  readonly input?: Buffer
  /** Stdout past this stops git: `overflow` is then true. */
  readonly maxOut?: number
}

export interface GitResult {
  readonly code: number
  readonly stdout: Buffer
  readonly stderr: string
  readonly overflow: boolean
}

const OUT_DEFAULT = 16 * 1024 * 1024
const ERR_MAX = 64 * 1024
/** A share's git never waits on a person. */
const TIMEOUT_MS = 120_000

function cleanEnv(extra: Readonly<Record<string, string>> | undefined): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  return { ...kept, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...(extra ?? {}) }
}

export function git(run: GitRun): Promise<GitResult> {
  const maxOut = run.maxOut ?? OUT_DEFAULT
  return new Promise((resolve) => {
    const child = spawn('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...run.args], {
      cwd: run.cwd,
      env: cleanEnv(run.env),
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const out: Buffer[] = []
    let outSize = 0
    let err = ''
    let overflow = false
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      if (overflow) return
      outSize += chunk.length
      if (outSize > maxOut) {
        overflow = true
        child.kill('SIGKILL')
        return
      }
      out.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (err.length < ERR_MAX) err += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: error.message, overflow: false })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err.slice(0, ERR_MAX), overflow })
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(run.input ?? Buffer.alloc(0))
  })
}

/** Git's own words, one line, for a sentence. */
export function gitWords(result: Pick<GitResult, 'stderr'>): string {
  const line = result.stderr.split('\n').map((one) => one.replace(/^(error|fatal): /, '').trim()).find((one) => one !== '')
  return (line ?? 'git did not say why').slice(0, 300)
}

/** NUL-separated output, split, empties dropped. */
export function nulList(out: Buffer): string[] {
  return out.toString('utf8').split('\0').filter((one) => one !== '')
}
