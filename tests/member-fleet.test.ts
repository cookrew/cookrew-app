import { describe, expect, it } from 'vitest'
import { roomFleetView } from '../src/main/fleet/member-fleet'
import type { FleetEvent, FleetSnapshot, FleetWorkspace } from '../src/shared/fleet'

/** A room member's fleet feed (member-fleet.ts): the room's workspace alone, its revs its own. */

const ws = (id: string, state: 'focused' | 'background' = 'background'): FleetWorkspace =>
  ({ id, name: id, icon: null, state, agents: [], loose: [], counts: { agents: 0, notes: 0, browsers: 0 } }) as unknown as FleetWorkspace

const snapshot = (rev: number): FleetEvent => ({
  type: 'snapshot',
  snapshot: { v: 1, rev, at: 1, machine: { name: 'sandbox', appVersion: null, profile: { kind: 'server', label: '', os: 'linux' } }, focusedWorkspaceId: 'w-other', workspaces: [ws('w-room'), ws('w-other', 'focused')] } as unknown as FleetSnapshot
})

describe('a room member’s fleet feed', () => {
  it('the snapshot holds the room’s workspace alone, focused', () => {
    const shown = roomFleetView('w-room')(snapshot(40))
    expect(shown?.type).toBe('snapshot')
    const snap = (shown as { snapshot: FleetSnapshot }).snapshot
    expect(snap.workspaces.map((one) => [one.id, one.state])).toEqual([['w-room', 'focused']])
    expect(snap.focusedWorkspaceId).toBe('w-room')
    expect(snap.rev).toBe(1)
  })

  it('drops other workspaces’ deltas and the owner’s focus, and numbers the rest without a gap', () => {
    const view = roomFleetView('w-room')
    view(snapshot(40))
    const agent = { id: 'a1', name: 'Planner' } as never
    const kept = [
      view({ type: 'agent', rev: 41, workspaceId: 'w-other', agent }),
      view({ type: 'focus', rev: 42, workspaceId: 'w-other' }),
      view({ type: 'agent', rev: 43, workspaceId: 'w-room', agent }),
      view({ type: 'workspace', rev: 44, workspace: ws('w-other') }),
      view({ type: 'workspace', rev: 45, workspace: ws('w-room') }),
      view({ type: 'workspace-gone', rev: 46, workspaceId: 'w-other' })
    ].filter((one): one is FleetEvent => one !== null)
    expect(kept.map((one) => [one.type, 'rev' in one ? one.rev : null])).toEqual([['agent', 2], ['workspace', 3]])
    expect((kept[1] as { workspace: FleetWorkspace }).workspace.state).toBe('focused')
  })
})
