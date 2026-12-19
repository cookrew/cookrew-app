import type { WorkspaceStore } from './store'

/** What taking the seed over reads, and the workspace menu's own moves it makes. */
export interface SeedMoves {
  readonly store: Pick<WorkspaceStore, 'list' | 'workspaceState' | 'renameWorkspace'>
  addDir(workspaceId: string, dir: string): unknown
  setPrimary(workspaceId: string, dir: string): unknown
  removeDir(workspaceId: string, dir: string): unknown
}

/**
 * A NEW SANDBOX TAKES ITS SEED WORKSPACE OVER (sandbox-boot.ts · adoptSeed):
 * renamed, the boot's folder made its primary. The seed's old folders go,
 * except one a terminal on it still runs in (the Conductor this app starts
 * on it): removing that one is refused, and refusing it failed every boot
 * (0.8.133–0.8.150, "Cannot remove a directory a live terminal is using").
 * It stays, a second folder of the same one workspace.
 */
export function takeSeedOver(moves: SeedMoves, workspaceId: string, name: string, dir: string): boolean {
  const { store } = moves
  const seed = store.list().workspaces.find((w) => w.id === workspaceId)
  if (!seed) return false
  const used = new Set(store.workspaceState(workspaceId).nodes.flatMap((node) => (node.kind === 'terminal' ? [node.cwd] : [])))
  store.renameWorkspace(workspaceId, name)
  moves.addDir(workspaceId, dir)
  moves.setPrimary(workspaceId, dir)
  for (const old of seed.dirs) if (old !== dir && !used.has(old)) moves.removeDir(workspaceId, old)
  return true
}
