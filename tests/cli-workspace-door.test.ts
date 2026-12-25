// `cookrew workspace create` and `remove` (box user test 2, bugs 5 and 11): the
// CLI refuses in the same sentence as the sheet, and says what a remove stopped
// and left.
import { describe, expect, it, vi } from 'vitest'
import { cmdWorkspace, type SocketServerDeps } from '../src/main/socket-server'
import type { CliRequest } from '../src/shared/model'
import type { WorkspaceCheck, WorkspaceRemovePlan } from '../src/shared/workspace-door'

const request = (args: string[], flags: Record<string, string | boolean> = {}): CliRequest =>
  ({ id: 'r', cmd: 'workspace', args, flags, terminalId: 'orch' })

const orch = { kind: 'terminal', id: 'orch', name: 'Conductor', orch: true }
const passed: WorkspaceCheck = { ok: true, name: 'Beta', dir: '/p', notes: [], suggestedDir: '/home/me' }
const plan: WorkspaceRemovePlan = {
  id: 'w', name: 'Alpha', stops: ['Shell', 'Conductor'], notes: 1, browsers: 0, keeps: ['/p'],
  forks: [{ worktree: '/wt', branch: 'cookrew/alpha', removable: false, reason: 'The worktree has uncommitted changes, so it stays.' }]
}

const deps = (over: Partial<SocketServerDeps> = {}): SocketServerDeps =>
  ({
    store: { node: () => orch, nodeAcrossWorkspaces: () => ({ node: orch, workspaceId: 'w' }) },
    checkWorkspace: () => passed,
    createWorkspace: vi.fn(() => ({ id: 'w', name: 'Beta', dir: '/p' })),
    workspaceRemovePlan: vi.fn(async () => plan),
    removeWorkspace: vi.fn(async () => ({ workspaces: [], activeId: '' })),
    isServed: () => false,
    ...over
  }) as unknown as SocketServerDeps

describe('cookrew workspace create', () => {
  it('refuses a bad folder in the check\'s sentence and makes nothing', async () => {
    const createWorkspace = vi.fn()
    const refused = deps({
      createWorkspace,
      checkWorkspace: () => ({ ...passed, ok: false, reason: 'There is no folder at /nope. Choose one that exists.' })
    })
    await expect(cmdWorkspace(request(['create', 'Ghost'], { dir: '/nope' }), refused)).rejects.toThrow(
      'There is no folder at /nope. Choose one that exists.'
    )
    expect(createWorkspace).not.toHaveBeenCalled()
  })

  it('says what the sheet would have said first', async () => {
    const noted = deps({ checkWorkspace: () => ({ ...passed, notes: ['"Alpha" already works in this folder, so their agents will share its files.'] }) })
    const said = await cmdWorkspace(request(['create', 'Beta'], { dir: '/p' }), noted)
    expect(said).toContain('Created and switched to workspace "Beta" (/p)')
    expect(said).toContain('"Alpha" already works in this folder')
  })
})

describe('cookrew workspace remove', () => {
  it('says what stopped, what went and what stayed', async () => {
    const said = await cmdWorkspace(request(['remove', 'Alpha']), deps())
    expect(said).toContain('Removed workspace "Alpha".')
    expect(said).toContain('Stopped 2 agents: Shell and Conductor.')
    expect(said).toContain('Deleted 1 note.')
    expect(said).toContain('Left /p on disk.')
    expect(said).toContain('Left worktree /wt and branch cookrew/alpha. The worktree has uncommitted changes, so it stays.')
  })

  it('passes --remove-worktree through', async () => {
    const removeWorkspace = vi.fn(async () => ({ workspaces: [], activeId: '' }))
    const clean = { ...plan, forks: [{ worktree: '/wt', branch: 'cookrew/alpha', removable: true }] }
    const said = await cmdWorkspace(
      request(['remove', 'Alpha'], { 'remove-worktree': true }),
      deps({ removeWorkspace, workspaceRemovePlan: async () => clean } as unknown as Partial<SocketServerDeps>)
    )
    expect(removeWorkspace).toHaveBeenCalledWith('Alpha', { worktree: true })
    expect(said).toContain('Removed worktree /wt and branch cookrew/alpha.')
  })
})

describe('cookrew workspace rename', () => {
  const renaming = (over: Partial<SocketServerDeps> = {}) => {
    const renameWorkspace = vi.fn((id: string, name: string) => ({ id, name, dir: '/p' }))
    const workspaces = [{ id: 'w', name: 'Alpha' }, { id: 'v', name: 'Beta' }]
    return {
      renameWorkspace,
      deps: deps({
        store: {
          node: () => orch,
          nodeAcrossWorkspaces: () => ({ node: orch, workspaceId: 'w' }),
          ownerOf: () => 'w',
          withOpContext: (_ctx: unknown, fn: () => unknown) => fn()
        },
        // Beta is on screen; the caller lives in Alpha.
        listWorkspaces: () => ({ workspaces, activeId: 'v' }),
        renameWorkspace,
        ...over
      } as unknown as Partial<SocketServerDeps>)
    }
  }

  it('renames the caller\'s own workspace with one name, not the one on screen', async () => {
    const { deps: d, renameWorkspace } = renaming()
    expect(await cmdWorkspace(request(['rename', 'Gamma']), d)).toBe('Renamed workspace "Alpha" → "Gamma"')
    expect(renameWorkspace).toHaveBeenCalledWith('w', 'Gamma')
  })

  it('renames the one named, by name in any case or by id', async () => {
    const { deps: d, renameWorkspace } = renaming()
    expect(await cmdWorkspace(request(['rename', 'beta', 'Gamma']), d)).toBe('Renamed workspace "Beta" → "Gamma"')
    await cmdWorkspace(request(['rename', 'v', 'Delta']), d)
    expect(renameWorkspace.mock.calls).toEqual([['v', 'Gamma'], ['v', 'Delta']])
  })

  it('refuses a workspace nobody has, no name, and words left unquoted', async () => {
    const { deps: d, renameWorkspace } = renaming()
    await expect(cmdWorkspace(request(['rename', 'Nope', 'Gamma']), d)).rejects.toThrow("Workspace 'Nope' not found")
    await expect(cmdWorkspace(request(['rename']), d)).rejects.toThrow(/Usage: cookrew workspace rename/)
    await expect(cmdWorkspace(request(['rename', 'Alpha', 'New', 'name']), d)).rejects.toThrow(/Usage: cookrew workspace rename/)
    expect(renameWorkspace).not.toHaveBeenCalled()
  })

  it('is the Orch\'s', async () => {
    const agent = { ...orch, orch: false }
    const { deps: d, renameWorkspace } = renaming({
      store: { node: () => agent, nodeAcrossWorkspaces: () => ({ node: agent, workspaceId: 'w' }) }
    } as unknown as Partial<SocketServerDeps>)
    await expect(cmdWorkspace(request(['rename', 'Gamma']), d)).rejects.toThrow('not the Orch')
    expect(renameWorkspace).not.toHaveBeenCalled()
  })
})
