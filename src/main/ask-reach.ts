// WHO A NAME CAN REACH — the card a teammate's `ask`, `check`, `note …` or
// `browser …` names, and whether reaching it must lay a cable.
//
// Owner, 2026-10-31: inside one workspace any teammate may ask any agent,
// note or browser, and the inquiry itself creates the cable. The wire stops
// being a permission granted in advance and becomes the record of who has
// asked whom — which is what the stage already reads it as (an agent's
// browsers and notes are the ones wired to it, terminal-attachments.ts).
//
// Owner, 2026-12-05: the workspace is no longer a wall. A card on ANOTHER
// workspace's canvas is reached by name too, and wired like any other; the
// old "never reached unwired" and "a served caller keeps to its wires" rules
// are retired (there are no served agents).
//
// Three sources, in this order, and the first that answers wins:
//   1. what the caller is already wired to, wherever it lives — a wired card
//      always wins a name clash, so nothing that worked before resolves
//      differently now;
//   2. every card on the caller's OWN canvas, found by name and wired;
//   3. every OTHER workspace's canvas — but only when exactly ONE card there
//      wears the name. Two of them is refused, never guessed: a first match
//      would make the address depend on which workspace was created first,
//      and a prompt would land on an agent the caller never meant.
import type { CanvasNode } from '../shared/model'
import type { WorkspaceNodeHit } from './store'

export type ReachKind = 'terminal' | 'note' | 'browser'

export interface ReachHit {
  node: CanvasNode
  workspaceId: string
  /** True when the caller is not wired to it yet: reaching it lays the cable. */
  wire: boolean
}

/** The name is worn by cards in more than one other workspace: refused. */
export interface ReachAmbiguous {
  ambiguous: readonly string[]
}

export interface WorkspaceCanvas {
  workspaceId: string
  nodes: readonly CanvasNode[]
}

export interface ReachInput {
  selfId: string
  name: string
  kind: ReachKind
  /** The caller's existing cables, resolved across workspaces. */
  wired: readonly WorkspaceNodeHit[]
  /** The caller's own canvas; null when it has none (a registry-only caller). */
  canvas: WorkspaceCanvas | null
  /**
   * Every OTHER workspace's canvas. A function because reading them may touch
   * disk, and the common ask is answered by sources 1 or 2 without it.
   */
  elsewhere?: () => readonly WorkspaceCanvas[]
}

export function reachByName(input: ReachInput): ReachHit | ReachAmbiguous | null {
  const wanted = input.name.toLowerCase()
  const matches = (node: CanvasNode): boolean =>
    node.id !== input.selfId && node.kind === input.kind && node.name.toLowerCase() === wanted
  const wired = input.wired.find((hit) => matches(hit.node))
  if (wired) return { node: wired.node, workspaceId: wired.workspaceId, wire: false }
  const local = input.canvas?.nodes.find(matches)
  if (local && input.canvas) return { node: local, workspaceId: input.canvas.workspaceId, wire: true }
  return reachElsewhere(input, matches)
}

function reachElsewhere(
  input: ReachInput,
  matches: (node: CanvasNode) => boolean
): ReachHit | ReachAmbiguous | null {
  if (!input.elsewhere) return null
  const ownId = input.canvas?.workspaceId
  const hits = input
    .elsewhere()
    .filter((canvas) => canvas.workspaceId !== ownId)
    .flatMap((canvas) => canvas.nodes.filter(matches).map((node) => ({ node, workspaceId: canvas.workspaceId })))
  if (hits.length === 0) return null
  if (hits.length > 1) return { ambiguous: [...new Set(hits.map((hit) => hit.workspaceId))] }
  return { ...hits[0], wire: true }
}
