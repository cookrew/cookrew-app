import { randomBytes } from 'node:crypto'
import type { WorkspaceState } from '../shared/model'
import { canvasPatch, type CanvasPatch } from '../shared/canvas-patch'
import { asksLightCanvas, lightCanvas } from './canvas-light'
import { CANVAS_HELD_PARAM, asksCanvasTag, canvasTag } from './canvas-tag'

/**
 * A CHANGE SENDS WHAT CHANGED. Every write of the store sent the whole document to every device
 * connected: 1.17 MB, or 524 KB light, because one note was saved or one card moved. A client that asks
 * (`changes=1`, beside `canvas=1`) is sent a `workspace-patch` instead (shared/canvas-patch.ts): about a
 * kilobyte. It names the document it starts from and the one it makes, by their tags; a client that
 * does not hold the first dials again saying what it holds, and is sent what changed since that one when
 * this machine still knows it, the whole document when it does not (too old, or another run).
 *
 * For a client whose notes come behind (canvas-light.ts) a patch is made between the LIGHT documents: a
 * cut note stays cut in a change as in the document. A switch is another canvas: it is sent whole.
 *
 * Client first: one that does not ask is answered as it always was.
 */
export const CHANGES_PARAM = 'changes'

export const asksCanvasChanges = (params: URLSearchParams): boolean =>
  asksCanvasTag(params) && params.get(CHANGES_PARAM) === '1'

/**
 * Which of two came later, for a client that lays patches: a read of the document and the stream's
 * changes reach it in any order, and a tag says what a canvas is, not when. Counted in this run of the
 * daemon, as each is first told of; another run's say nothing of these.
 */
const RUN = randomBytes(6).toString('hex')
const turns = new WeakMap<WorkspaceState, string>()
let told = 0

export function canvasSeq(state: WorkspaceState): string {
  const held = turns.get(state)
  if (held !== undefined) return held
  const seq = `${RUN}.${(told += 1)}`
  turns.set(state, seq)
  return seq
}

/**
 * The last canvases a client that lays patches was told of: one that comes back holding one of these is
 * sent what changed since. They share every node nobody touched, so a handful costs their lists.
 */
const RECENT = 64
const recent = new Map<string, WorkspaceState>()

function remember(state: WorkspaceState): void {
  const tag = canvasTag(state)
  recent.delete(tag)
  recent.set(tag, state)
  for (const oldest of recent.keys()) {
    if (recent.size <= RECENT) break
    recent.delete(oldest)
  }
}

export type CanvasFrame =
  | readonly ['workspace', WorkspaceState & { tag: string; seq: string }]
  | readonly ['workspace-patch', CanvasPatch]

/** More of the canvas than this changed at once is another canvas: it is sent whole. */
const PATCH_NODES_SHARE = 0.5

export interface CanvasTelling {
  /** What the stream opens with. `reading`: the client is reading the document itself at this moment (the boot nonce). */
  opening(state: WorkspaceState, reading: boolean): CanvasFrame | null
  /** What a change is told as; `whole`: another canvas altogether (a switch). */
  change(state: WorkspaceState, whole?: boolean): CanvasFrame | null
}

/** What one stream of a client that asked for changes is told of the canvas. */
export function canvasTelling(params: URLSearchParams): CanvasTelling {
  const shown = asksLightCanvas(params) ? lightCanvas : (state: WorkspaceState): WorkspaceState => state
  /** What this client was last told. */
  let last: WorkspaceState | null = null
  const wholly = (state: WorkspaceState): CanvasFrame => {
    remember((last = state))
    return ['workspace', { ...shown(state), tag: canvasTag(state), seq: canvasSeq(state) }]
  }
  const since = (before: WorkspaceState, state: WorkspaceState): CanvasFrame => {
    const patch = canvasPatch(shown(before), shown(state), { from: canvasTag(before), to: canvasTag(state), seq: canvasSeq(state) })
    if ((patch.nodes?.length ?? 0) + (patch.gone?.length ?? 0) > PATCH_NODES_SHARE * Math.max(state.nodes.length, 8)) return wholly(state)
    remember((last = state))
    return ['workspace-patch', patch]
  }
  return {
    opening(state, reading) {
      const have = params.get(CANVAS_HELD_PARAM)
      if (reading || have === canvasTag(state)) {
        remember((last = state))
        return null
      }
      const held = have !== null ? recent.get(have) : undefined
      return held ? since(held, state) : wholly(state)
    },
    change(state, whole = false) {
      if (whole || last === null) return wholly(state)
      return canvasTag(last) === canvasTag(state) ? null : since(last, state)
    }
  }
}
