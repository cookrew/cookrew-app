import type { WorkspaceState } from './model'

/**
 * The Figma model: a SELECTION of canvas elements is the unit of copy/save,
 * and the cables between selected elements travel with it. These helpers are
 * pure and shared — the renderer builds specs/labels from them and main
 * scopes snapshots with them, so the two sides cannot disagree about what a
 * selection contains.
 */

/**
 * The state a scoped template snapshots: selected nodes in canvas order plus
 * ONLY the cables whose both ends are selected — a dangling cable must never
 * travel. A full selection is the identity.
 */
export function scopeToSelection(state: WorkspaceState, ids: readonly string[]): WorkspaceState {
  const included = new Set(ids)
  return {
    ...state,
    nodes: state.nodes.filter((n) => included.has(n.id)),
    connections: state.connections.filter((c) => included.has(c.a) && included.has(c.b))
  }
}

