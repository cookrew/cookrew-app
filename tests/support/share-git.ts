import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Real git in temp folders, for the sandbox-share tests. */

const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.test', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: ENV,
    encoding: 'utf8'
  })
}

export function tempDir(label: string): string {
  return mkdtempSync(path.join(os.tmpdir(), `cookrew-test-${label}-`))
}

export function writeTree(root: string, files: Readonly<Record<string, string | Buffer>>): void {
  for (const [name, data] of Object.entries(files)) {
    const full = path.join(root, name)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, data)
  }
}

/** A repository with these files committed. */
export function repoWith(files: Readonly<Record<string, string | Buffer>>): string {
  const dir = tempDir('repo')
  sh(dir, 'init', '-q')
  writeTree(dir, files)
  sh(dir, 'add', '-A')
  sh(dir, 'commit', '-q', '-m', 'first')
  return dir
}

export function cleanup(...dirs: string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}

/** Ten numbered lines, one changed if asked. */
export function lines(change: Readonly<Record<number, string>> = {}): string {
  return Array.from({ length: 10 }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
}
