import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { GitInfoCache, addWorktree, gitInfo, parseAheadBehind, parseBranch } from '../src/main/git'
import type { GitInfo } from '../src/shared/model'

function initRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-git-'))
  const run = (args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  run(['init', '-b', 'main'])
  run(['config', 'user.email', 'test@cookrew.dev'])
  run(['config', 'user.name', 'Test'])
  writeFileSync(path.join(dir, 'README.md'), '# repo\n')
  run(['add', '.'])
  run(['commit', '-m', 'init'])
  return dir
}

describe('parseAheadBehind', () => {
  it('reads ahead/behind from a status -sb header', () => {
    expect(parseAheadBehind('## main...origin/main [ahead 2, behind 3]')).toEqual({
      ahead: 2,
      behind: 3
    })
    expect(parseAheadBehind('## main...origin/main [ahead 1]')).toEqual({ ahead: 1, behind: 0 })
    expect(parseAheadBehind('## main')).toEqual({ ahead: 0, behind: 0 })
  })
})

describe('parseBranch', () => {
  it('reads the branch from every header git writes', () => {
    expect(parseBranch('## main')).toBe('main')
    expect(parseBranch('## feat/a.b-c...origin/feat/a.b-c [ahead 2, behind 3]')).toBe('feat/a.b-c')
    expect(parseBranch('## main...origin/main [gone]')).toBe('main')
    expect(parseBranch('## HEAD (no branch)')).toBeNull()
    expect(parseBranch('## No commits yet on main')).toBeNull()
    expect(parseBranch('## No commits yet on main...origin/main [gone]')).toBeNull()
    expect(parseBranch('')).toBeNull()
  })
})

describe('gitInfo', () => {
  it('has no branch when detached, or before the first commit', async () => {
    const dir = initRepo()
    execFileSync('git', ['checkout', '--detach'], { cwd: dir, stdio: 'ignore' })
    expect(await gitInfo(dir)).toMatchObject({ isRepo: true, branch: null, dirty: false })
    const fresh = mkdtempSync(path.join(tmpdir(), 'cookrew-unborn-'))
    execFileSync('git', ['init', '-b', 'main'], { cwd: fresh, stdio: 'ignore' })
    expect(await gitInfo(fresh)).toMatchObject({ isRepo: true, branch: null })
  })

  it('reports a clean repo with its branch and root', async () => {
    const dir = initRepo()
    const info = await gitInfo(dir)
    expect(info.isRepo).toBe(true)
    expect(info.branch).toBe('main')
    expect(info.dirty).toBe(false)
    expect(info.root).not.toBeNull()
  })

  it('reports dirty when the tree has uncommitted changes', async () => {
    const dir = initRepo()
    writeFileSync(path.join(dir, 'new.txt'), 'change')
    const info = await gitInfo(dir)
    expect(info.isRepo).toBe(true)
    expect(info.dirty).toBe(true)
  })

  it('finds the repo from a folder deep inside it', async () => {
    const dir = initRepo()
    const deep = path.join(dir, 'a', 'b')
    mkdirSync(deep, { recursive: true })
    expect(await gitInfo(deep)).toMatchObject({ isRepo: true, branch: 'main', root: (await gitInfo(dir)).root })
  })

  it('reports not-a-repo for a plain directory', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-plain-'))
    const info = await gitInfo(dir)
    expect(info.isRepo).toBe(false)
    expect(info.root).toBeNull()
  })
})

describe('GitInfoCache', () => {
  it('serves cached results within the TTL and re-queries after it', async () => {
    let calls = 0
    const stub = async (): Promise<GitInfo> => {
      calls += 1
      return { isRepo: true, root: '/r', branch: 'main', dirty: false, ahead: 0, behind: 0 }
    }
    const cache = new GitInfoCache(stub)
    await cache.info('/r', 1000)
    await cache.info('/r', 2000)
    expect(calls).toBe(1)
    await cache.info('/r', 10_000)
    expect(calls).toBe(2)
  })

  it('coalesces concurrent callers into one query', async () => {
    let calls = 0
    const cache = new GitInfoCache(async () => {
      calls += 1
      return { isRepo: false, root: null, branch: null, dirty: false, ahead: 0, behind: 0 }
    })
    await Promise.all([cache.info('/r', 0), cache.info('/r', 0)])
    expect(calls).toBe(1)
  })

  it('a glance never waits for a refresh, shows it next time, and waits after an invalidate', async () => {
    const answers: Array<(info: GitInfo) => void> = []
    const on = (branch: string): GitInfo => ({ isRepo: true, root: '/r', branch, dirty: false, ahead: 0, behind: 0 })
    const cache = new GitInfoCache(() => new Promise((resolve) => answers.push(resolve)))
    const first = cache.glance('/r', 0) // never answered for: this one waits
    answers[0](on('one'))
    expect((await first).branch).toBe('one')
    // Past the TTL: the old answer now, twice, while ONE refresh is out.
    expect((await cache.glance('/r', 10_000)).branch).toBe('one')
    expect((await cache.glance('/r', 10_001)).branch).toBe('one')
    expect(answers).toHaveLength(1) // no process was started before the answer was out
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    const acting = cache.info('/r', 10_002) // whoever acts on it waits for the new one
    answers[1](on('two'))
    expect((await acting).branch).toBe('two')
    expect((await cache.glance('/r', 10_003)).branch).toBe('two')
    cache.invalidate('/r')
    const after = cache.glance('/r', 10_004)
    answers[2](on('three'))
    expect((await after).branch).toBe('three')
  })

  it('refreshes one folder at a time behind the glances', async () => {
    let running = 0
    let most = 0
    let asked = 0
    const cache = new GitInfoCache(async () => {
      asked += 1
      most = Math.max(most, (running += 1))
      await new Promise((resolve) => setTimeout(resolve, 2))
      running -= 1
      return { isRepo: false, root: null, branch: null, dirty: false, ahead: 0, behind: 0 }
    })
    const dirs = ['/a', '/b', '/c', '/d']
    for (const dir of dirs) await cache.info(dir, 0)
    most = 0
    await Promise.all(dirs.map((dir) => cache.glance(dir, 10_000)))
    await vi.waitFor(() => expect(asked).toBe(8))
    expect(most).toBe(1)
  })

  it('invalidate forces a re-query', async () => {
    let calls = 0
    const cache = new GitInfoCache(async () => {
      calls += 1
      return { isRepo: false, root: null, branch: null, dirty: false, ahead: 0, behind: 0 }
    })
    await cache.info('/r', 0)
    cache.invalidate('/r')
    await cache.info('/r', 100)
    expect(calls).toBe(2)
  })
})

describe('addWorktree', () => {
  it('creates a worktree on a new branch pointing at the fork path', async () => {
    const repo = initRepo()
    const wt = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-wt-')), 'fork')
    const result = await addWorktree(repo, wt, 'fork-branch')
    expect(result.ok).toBe(true)
    const info = await gitInfo(wt)
    expect(info.isRepo).toBe(true)
    expect(info.branch).toBe('fork-branch')
  })

  it('resolves ok:false (never throws) when the repo path is invalid', async () => {
    const notRepo = mkdtempSync(path.join(tmpdir(), 'cookrew-norepo-'))
    const result = await addWorktree(notRepo, path.join(notRepo, 'wt'), 'b')
    expect(result.ok).toBe(false)
  })
})
