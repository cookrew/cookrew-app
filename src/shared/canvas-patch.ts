import type { CanvasNode, WorkspaceState } from './model'

/**
 * WHAT CHANGED BETWEEN TWO CANVASES. Every change of the store sent the whole document to every device:
 * a megabyte because a page in a card navigated. A client that asks is sent this instead: the nodes that
 * are new or not what they were, whole; the ids that went; and of the rest (name, folders,
 * connections, places) the fields that changed. The other side of it is native/core/source/canvas_doc.go.
 *
 * A canvas is replaced, never edited (store.ts), and a change keeps every node it does not touch, so the
 * nodes are compared as objects; one that was replaced by its equal (a patch that wrote what was there)
 * is compared as text, and is no change.
 *
 * No import but types: the Go side's test runs this file as it is.
 */
export interface CanvasPatch {
  /** The canvas it starts from, and the one it makes (main/canvas-tag.ts). */
  readonly from: string
  readonly to: string
  /** When the one it makes was: `run.number`, later is higher within a run (canvas-tag.ts · canvasSeq). */
  readonly seq: string
  readonly nodes?: readonly CanvasNode[]
  readonly gone?: readonly string[]
  /** Every id in its place, only where it is not the old order less what went, with the new at the end. */
  readonly order?: readonly string[]
  /** The other fields that are new or changed. */
  readonly set?: Readonly<Record<string, unknown>>
  /** The other fields that are there no more. */
  readonly unset?: readonly string[]
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

export function canvasPatch(before: WorkspaceState, after: WorkspaceState, made: Pick<CanvasPatch, 'from' | 'to' | 'seq'>): CanvasPatch {
  const old = new Map(before.nodes.map((node) => [node.id, node]))
  const now = new Set(after.nodes.map((node) => node.id))
  const nodes = after.nodes.filter((node) => {
    const was = old.get(node.id)
    return was === undefined || !same(was, node)
  })
  const gone = before.nodes.filter((node) => !now.has(node.id)).map((node) => node.id)
  const order = after.nodes.map((node) => node.id)
  const laid = [...before.nodes.filter((node) => now.has(node.id)), ...nodes.filter((node) => !old.has(node.id))].map((node) => node.id)

  const { nodes: _before, ...was } = before as WorkspaceState & Record<string, unknown>
  const { nodes: _after, ...is } = after as WorkspaceState & Record<string, unknown>
  // An undefined field is no field on the wire.
  const set = Object.fromEntries(Object.entries(is).filter(([key, value]) => value !== undefined && !same(was[key], value)))
  const unset = Object.keys(was).filter((key) => was[key] !== undefined && is[key] === undefined)
  return {
    ...made,
    ...(nodes.length > 0 ? { nodes } : {}),
    ...(gone.length > 0 ? { gone } : {}),
    ...(laid.length !== order.length || laid.some((id, i) => id !== order[i]) ? { order } : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {})
  }
}
