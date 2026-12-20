import type { WorkspaceStore } from './store'

/** What taking the seed over reads, and the workspace menu's own moves it makes. */
export interface SeedMoves {
  readonly store: Pick<WorkspaceStore, 'list' | 'workspaceState' | 'renameWorkspace'>
  addDir(workspaceId: string, dir: string): unknown
  setPrimary(workspaceId: string, dir: string): unknown
  removeDir(workspaceId: string, dir: string): unknown
  /** Point a card that has not started at another folder; false when it runs and cannot move. */
  moveCard?(cardId: string, dir: string): boolean
}

/**
 * A NEW SANDBOX TAKES ITS SEED WORKSPACE OVER (sandbox-boot.ts · adoptSeed):
 * renamed, the boot's folder made its one folder. The cards this app put on
 * the seed (the Conductor) move there with it: left in the seed's old folder,
 * the home folder, Claude asks whether to trust it and Cookrew refuses to
 * start it, so @Conductor went unanswered (12-20). A card that already runs
 * cannot move; its folder stays, a second folder of the same workspace, since
 * removing a folder a live terminal uses is refused (0.8.133–0.8.151 failed
 * every boot on that).
 */
export function takeSeedOver(moves: SeedMoves, workspaceId: string, name: string, dir: string): boolean {
  const { store } = moves
  const seed = store.list().workspaces.find((w) => w.id === workspaceId)
  if (!seed) return false
  store.renameWorkspace(workspaceId, name)
  moves.addDir(workspaceId, dir)
  moves.setPrimary(workspaceId, dir)
  const used = new Set<string>()
  for (const node of store.workspaceState(workspaceId).nodes) {
    if (node.kind !== 'terminal' || node.cwd === dir) continue
    if (!moves.moveCard?.(node.id, dir)) used.add(node.cwd)
  }
  for (const old of seed.dirs) if (old !== dir && !used.has(old)) moves.removeDir(workspaceId, old)
  return true
}
