import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { roomDiff, runGit, scrubGitEnv } from '../src/main/room/room-diff'

/**
 * THE DIFF IS THE WORKSPACE'S AND ONLY THE WORKSPACE'S (security review
 * 2026-11-30). `git diff` is run with an environment that cannot point it at
 * another repository — no GIT_DIR, no GIT_WORK_TREE, no GIT_INDEX_FILE, no
 * global config, a throwaway HOME — and only a workspace whose `.git` is a
 * real directory is a repository. A `.git` file (a `gitdir:` pointer) is
 * refused, because it names a repository somewhere else.
 */

const dirs: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-diff-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const git = (dir: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...args], { cwd: dir, stdio: 'ignore' })
}
const repoWithChange = (name: string, word: string): string => {
  const dir = scratch()
  git(dir, 'init', '-q')
  writeFileSync(path.join(dir, name), `old\n`)
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  writeFileSync(path.join(dir, name), `old\n${word}\n`)
  return dir
}

describe('the environment git runs in', () => {
  it('drops every GIT_* variable, and adds the ones that keep git to this folder', () => {
    const env = scrubGitEnv(
      { PATH: '/usr/bin', HOME: '/someone', GIT_DIR: '/elsewhere/.git', GIT_WORK_TREE: '/elsewhere', GIT_INDEX_FILE: '/elsewhere/index', GIT_OBJECT_DIRECTORY: '/elsewhere/objects', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/elsewhere/alt', GIT_CONFIG_GLOBAL: '/someone/.gitconfig', GIT_CONFIG_SYSTEM: '/etc/gitconfig' },
      '/tmp/empty-home'
    )
    expect(Object.keys(env).filter((key) => key.startsWith('GIT_DIR') || key === 'GIT_WORK_TREE' || key === 'GIT_INDEX_FILE' || key === 'GIT_OBJECT_DIRECTORY' || key === 'GIT_ALTERNATE_OBJECT_DIRECTORIES' || key === 'GIT_CONFIG_SYSTEM')).toEqual([])
    expect(env).toMatchObject({ PATH: '/usr/bin', HOME: '/tmp/empty-home', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' })
  })
})

describe('the workspace’s diff', () => {
  it('is this workspace’s, even when the environment names another repository', async () => {
    const mine = repoWithChange('mine.txt', 'MINE-ONLY')
    const other = repoWithChange('theirs.txt', 'THEIRS-ONLY')
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE }
    process.env.GIT_DIR = path.join(other, '.git')
    process.env.GIT_WORK_TREE = other
    process.env.GIT_INDEX_FILE = path.join(other, '.git', 'index')
    try {
      const diff = await roomDiff(mine)
      expect(diff.text).toContain('MINE-ONLY')
      expect(diff.text).not.toContain('THEIRS-ONLY')
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('refuses a .git file: it points at a repository somewhere else', async () => {
    const elsewhere = repoWithChange('secret.txt', 'SECRET')
    const workspace = scratch()
    writeFileSync(path.join(workspace, 'work.txt'), 'x\n')
    writeFileSync(path.join(workspace, '.git'), `gitdir: ${path.join(elsewhere, '.git')}\n`)
    const diff = await roomDiff(workspace)
    expect(diff.text).not.toContain('SECRET')
    expect(diff.text).toMatch(/not a git repository/i)
  })

  it('says a folder with no repository has none, without asking a parent repository', async () => {
    const parent = repoWithChange('outer.txt', 'OUTER')
    const inside = path.join(parent, 'inner')
    mkdirSync(inside)
    writeFileSync(path.join(inside, 'work.txt'), 'x\n')
    expect((await roomDiff(inside)).text).toMatch(/not a git repository/i)
  })

  it('no longer passes the process environment straight through', async () => {
    // The old bug: env: { ...process.env }. A GIT_* variable there redirected git.
    const seen: string[][] = []
    const fake = async (args: readonly string[]): Promise<string> => {
      seen.push([...args])
      return ''
    }
    await roomDiff(repoWithChange('a.txt', 'b'), fake)
    expect(seen.every((args) => args.includes('--git-dir') && args.includes('--work-tree'))).toBe(true)
    expect(seen.every((args) => args.some((one) => one.startsWith('core.worktree=')))).toBe(true)
    expect(runGit).toBeTypeOf('function')
  })
})
