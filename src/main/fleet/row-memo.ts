// WHAT A BUILD ALREADY WORKED OUT, kept for the next one.
//
// The feed is rebuilt a few times a second while anyone watches, and in most
// builds one agent of two hundred moved. Every other row is the same words
// scrubbed and cut again: 13 ms of the main thread to say nothing new. So a
// row is kept with the facts it was made from, and handed back, the SAME
// object, while those facts hold; the service then compares by identity.
//
// Only what is a pure function of its key is kept here. The phase, and since
// when, is worked out on every build (build.ts) and is part of the key.

import type { TerminalNodeData, WorkspaceMeta, WorkspaceState } from '../../shared/model'
import type { FleetAgent, FleetAttachment, FleetWorkspace } from '../../shared/fleet'

/** Everything a canvas alone decides about its rows: no agent's turn is in it. */
export interface CanvasShape {
  terminals: readonly TerminalNodeData[]
  attachmentsOf: ReadonlyMap<string, FleetAttachment[]>
  loose: FleetAttachment[]
  newest: FleetAttachment | null
  slots: NonNullable<FleetWorkspace['slots']>
  notes: number
  browsers: number
}

interface HeldAgent {
  key: readonly unknown[]
  row: FleetAgent
}

interface HeldWorkspace {
  key: readonly unknown[]
  agents: readonly FleetAgent[]
  row: FleetWorkspace
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, i) => Object.is(item, b[i]))

export class RowMemo {
  private shapes = new Map<string, { state: WorkspaceState; shape: CanvasShape }>()
  private agents = new Map<string, HeldAgent>()
  private workspaces = new Map<string, HeldWorkspace>()
  private scrubbedBy: number | null = null

  /**
   * Called once per build, before any row. The scrubber hides the secrets this
   * desktop holds NOW, which no row's key can see: when they moved
   * (scrub.ts · version), every row is worked out again.
   */
  open(scrubVersion: number): void {
    if (scrubVersion === this.scrubbedBy) return
    this.shapes = new Map()
    this.agents = new Map()
    this.workspaces = new Map()
    this.scrubbedBy = scrubVersion
  }

  /**
   * A state is replaced, never edited (store.ts · stateOf), so the object is
   * its version. `make` gets the shape before it, to keep what did not move: a
   * card dragged across the canvas must not make every agent's row anew.
   */
  shape(workspaceId: string, state: WorkspaceState, make: (before: CanvasShape | undefined) => CanvasShape): CanvasShape {
    const held = this.shapes.get(workspaceId)
    if (held?.state === state) return held.shape
    const shape = make(held?.shape)
    this.shapes.set(workspaceId, { state, shape })
    return shape
  }

  agent(node: TerminalNodeData, key: readonly unknown[], make: () => FleetAgent): FleetAgent {
    const held = this.agents.get(node.id)
    if (held && sameList(held.key, key)) return held.row
    const row = make()
    this.agents.set(node.id, { key, row })
    return row
  }

  workspace(meta: WorkspaceMeta, key: readonly unknown[], agents: readonly FleetAgent[], make: () => FleetWorkspace): FleetWorkspace {
    const held = this.workspaces.get(meta.id)
    if (held && sameList(held.key, key) && sameList(held.agents, agents)) return held.row
    const row = make()
    this.workspaces.set(meta.id, { key, agents, row })
    return row
  }

  /** Forget agents and workspaces a build no longer saw. */
  keepOnly(agentIds: { has: (id: string) => boolean }, workspaceIds: ReadonlySet<string>): void {
    for (const id of this.agents.keys()) if (!agentIds.has(id)) this.agents.delete(id)
    for (const id of this.workspaces.keys()) if (!workspaceIds.has(id)) this.workspaces.delete(id)
    for (const id of this.shapes.keys()) if (!workspaceIds.has(id)) this.shapes.delete(id)
  }
}
