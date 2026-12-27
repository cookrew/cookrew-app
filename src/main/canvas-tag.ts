import { createHash } from 'node:crypto'
import type { WorkspaceState } from '../shared/model'

/**
 * WHICH CANVAS THIS IS, IN A FEW BYTES. A device holds the whole workspace document (a megabyte) and
 * was sent it again at every reconnect, changed or not. A client that asks (`canvas=1` on
 * /api/workspace and /api/events) is told the tag of each document it is sent, and says the one it
 * holds when it comes back (`have=`): the same one is not sent again.
 *
 * The tag is made of what is in the canvas, so it is the same after a restart of the daemon, which is
 * when every device comes back at once. A canvas is replaced, never edited (store.ts · stateOf), so it
 * is made once for each, however many streams ask, and not at all while nobody does. The git
 * chips /api/workspace adds are not in it: they are looked up, not part of the canvas.
 */
const tags = new WeakMap<WorkspaceState, string>()

export function canvasTag(state: WorkspaceState): string {
  const held = tags.get(state)
  if (held !== undefined) return held
  const tag = createHash('sha256').update(JSON.stringify(state)).digest('base64url').slice(0, 22)
  tags.set(state, tag)
  return tag
}

/** Client-first: a client that does not say so is answered as it always was. */
export const CANVAS_PARAM = 'canvas'
export const CANVAS_HELD_PARAM = 'have'

export const asksCanvasTag = (params: URLSearchParams): boolean => params.get(CANVAS_PARAM) === '1'

/** Whether a stream that opens for this canvas has nothing to send: the client holds it. */
export const holdsCanvas = (params: URLSearchParams, state: WorkspaceState): boolean =>
  asksCanvasTag(params) && params.get(CANVAS_HELD_PARAM) === canvasTag(state)

export const tagged = (state: WorkspaceState): WorkspaceState & { tag: string } => ({ ...state, tag: canvasTag(state) })
