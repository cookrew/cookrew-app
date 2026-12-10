import type { FleetEvent } from '../../shared/fleet'

/**
 * A ROOM MEMBER'S FLEET FEED (owner 2026-12-10: a member sees the room as the
 * owner's app draws it, and the Agents view is drawn from this feed). The
 * machine's feed names every workspace on the sandbox; a member's names the
 * room's one, always the focused one:
 *
 *   snapshot        the room's workspace alone, focused
 *   agent, workspace, workspace-gone
 *                   the room's workspace's only
 *   focus           never: the owner moving between workspaces is not the room's
 *
 * Revs are this feed's own, one after another (a client takes a gap for a lost
 * delta and reads the feed again), so a delta that is not the room's leaves no
 * hole behind it. One per stream: it counts what it sent.
 */
export function roomFleetView(workspaceId: string): (event: FleetEvent) => FleetEvent | null {
  let rev = 0
  return (event) => {
    switch (event.type) {
      case 'snapshot': {
        const workspaces = event.snapshot.workspaces
          .filter((one) => one.id === workspaceId)
          .map((one) => ({ ...one, state: 'focused' as const }))
        rev += 1
        return { type: 'snapshot', snapshot: { ...event.snapshot, rev, focusedWorkspaceId: workspaceId, workspaces } }
      }
      case 'agent':
        if (event.workspaceId !== workspaceId) return null
        rev += 1
        return { ...event, rev }
      case 'workspace':
        if (event.workspace.id !== workspaceId) return null
        rev += 1
        return { ...event, rev, workspace: { ...event.workspace, state: 'focused' } }
      case 'workspace-gone':
        if (event.workspaceId !== workspaceId) return null
        rev += 1
        return { ...event, rev }
      case 'focus':
        return null
    }
  }
}
