import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { mainTreesOf, trimRepoWorktrees, type TrimGit } from '../src/main/worktree-trim'

const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY
const MAIN = path.resolve('/repo')
const wt = (name: string): string => path.join(MAIN, '.claude', 'worktrees', name)
const gitPath = (dir: string): string => dir.replace(/\\/g, '/')

interface Tree {
  head: string
  merged: boolean
  /** `git cherry` output when not an ancestor; absent: a '+' (not on base). */
  cherry?: string
  status: string
  touched: number | null
}

function world(trees: Record<string, Tree>, over: { upstream?: string | null; listFails?: boolean } = {}) {
  const calls: string[][] = []
  const git: TrimGit = {
    run: async (cwd, args) => {
      calls.push([cwd, ...args])
      const key = args.join(' ')
      if (key === 'worktree prune') return ''
      if (key.startsWith('rev-parse --abbrev-ref --symbolic-full-name')) {
        if (over.upstream === null) throw new Error('no upstream')
        return over.upstream ?? 'origin/dev'
      }
      if (key === 'worktree list --porcelain') {
        if (over.listFails) throw new Error('boom')
        const blocks = [`worktree ${gitPath(MAIN)}\nHEAD m\nbranch refs/heads/dev`]
        for (const [name, tree] of Object.entries(trees)) blocks.push(`worktree ${gitPath(wt(name))}\nHEAD ${tree.head}\nbranch refs/heads/${name}`)
        return blocks.join('\n\n')
      }
      const tree = Object.entries(trees).find(([name]) => wt(name) === cwd)?.[1]
      if (!tree) throw new Error(`unexpected ${cwd} ${key}`)
      if (key === 'rev-parse --absolute-git-dir') return path.join(MAIN, '.git', 'worktrees', 'x')
      if (key.startsWith('merge-base --is-ancestor')) {
        if (!tree.merged) throw new Error('exit 1')
        return ''
      }
      if (key.startsWith('cherry ')) return tree.cherry ?? '+ 1234'
      if (key === 'status --porcelain') return tree.status
      throw new Error(`unexpected ${key}`)
    }
  }
  const removed: string[] = []
  const deps = {
    git,
    touchedAt: (dir: string) => Object.entries(trees).find(([name]) => wt(name) === dir)?.[1].touched ?? null,
    isRealDir: () => true,
    remove: (dir: string) => void removed.push(dir),
    processCwds: async () => [] as string[]
  }
  return { deps, removed, calls }
}

const old = NOW - 10 * DAY

describe('trimRepoWorktrees — only what can be rebuilt, only where the work is on the base', () => {
  it('removes node_modules of a merged, clean, idle worktree and nothing else', async () => {
    const { deps, removed } = world({ done: { head: 'a', merged: true, status: '', touched: old } })
    const result = await trimRepoWorktrees(MAIN, NOW, deps)
    expect(removed).toEqual([path.join(wt('done'), 'node_modules')])
    expect(result.trimmed).toEqual([wt('done')])
  })

  it('keeps unmerged work, a dirty tree, a recent one and an unreadable one', async () => {
    const { deps, removed } = world({
      open: { head: 'b', merged: false, status: '', touched: old },
      dirty: { head: 'c', merged: true, status: ' M src/a.ts', touched: old },
      fresh: { head: 'd', merged: true, status: '', touched: NOW - DAY },
      unknown: { head: 'e', merged: true, status: '', touched: null }
    })
    const result = await trimRepoWorktrees(MAIN, NOW, deps)
    expect(removed).toEqual([])
    expect(result.kept).toBe(4)
  })

  it('takes a lane rebased before it landed (every patch on base), keeps one with a patch missing', async () => {
    const { deps, removed } = world({
      rebased: { head: 'r', merged: false, cherry: '- aaa\n- bbb', status: '', touched: old },
      partial: { head: 'p', merged: false, cherry: '- aaa\n+ ccc', status: '', touched: old }
    })
    await trimRepoWorktrees(MAIN, NOW, deps)
    expect(removed).toEqual([path.join(wt('rebased'), 'node_modules')])
  })

  it('keeps a worktree a running process works in', async () => {
    const { deps, removed } = world({ done: { head: 'a', merged: true, status: '', touched: old } })
    await trimRepoWorktrees(MAIN, NOW, { ...deps, processCwds: async () => [path.join(wt('done'), 'src')] })
    expect(removed).toEqual([])
  })

  it('never touches the main tree, a symlinked node_modules, or anything when the process look fails', async () => {
    const { deps, removed } = world({ done: { head: 'a', merged: true, status: '', touched: old } })
    await trimRepoWorktrees(MAIN, NOW, { ...deps, isRealDir: () => false })
    await trimRepoWorktrees(MAIN, NOW, {
      ...deps,
      processCwds: async () => {
        throw new Error('lsof failed')
      }
    })
    expect(removed).toEqual([])
  })

  it('does nothing without a base to measure against, or when the listing fails', async () => {
    const tree = { done: { head: 'a', merged: true, status: '', touched: old } }
    const a = world(tree, { upstream: null })
    a.deps.git = {
      run: async (cwd, args) => {
        if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return 'HEAD'
        return (await world(tree, { upstream: null }).deps.git.run(cwd, args)) as string
      }
    }
    await trimRepoWorktrees(MAIN, NOW, a.deps)
    expect(a.removed).toEqual([])
    const b = world(tree, { listFails: true })
    await trimRepoWorktrees(MAIN, NOW, b.deps)
    expect(b.removed).toEqual([])
  })

  it('prunes the records of worktrees whose directories are gone', async () => {
    const { deps, calls } = world({})
    await trimRepoWorktrees(MAIN, NOW, deps)
    expect(calls).toContainEqual([MAIN, 'worktree', 'prune'])
  })
})

describe('mainTreesOf', () => {
  it('maps card directories to their distinct main trees and skips non-repos', async () => {
    const bare = path.resolve('/bare')
    const git: TrimGit = {
      run: async (cwd) => {
        if (cwd.startsWith(MAIN)) return path.join(MAIN, '.git')
        if (cwd === bare) return path.resolve('/srv/bare.git')
        throw new Error('not a repo')
      }
    }
    expect(await mainTreesOf(git, [MAIN, wt('a'), path.resolve('/tmp'), bare])).toEqual([MAIN])
  })
})
