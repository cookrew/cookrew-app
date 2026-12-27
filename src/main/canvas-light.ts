import { createHash } from 'node:crypto'
import type { CanvasNode, NoteNodeData, WorkspaceState } from '../shared/model'
import { NOTE_WIRE_HEAD } from '../shared/wire-canvas'
import { asksCanvasTag, canvasTag } from './canvas-tag'

/**
 * A DEVICE'S DOCUMENT IS LIGHT, AND ITS NOTES COME BEHIND. Of a 1.24 MB workspace document 704 KB were the
 * bodies of notes, and none of them is in the first picture: a note is drawn from its opening lines
 * until it is opened. A client that asks (`notes=later`, with `canvas=1`) is sent every document with its
 * long notes cut to their head (wire-canvas.ts · NOTE_WIRE_HEAD), each saying its whole length
 * (`contentBytes`) and which body it is (`contentTag`), and no whole document behind it. It reads the
 * bodies it does not hold in one read of its own (`/api/workspace?bodies=`), after its first picture,
 * and keeps them by their tag: a note that did not change is never read again.
 *
 * Client first: one that does not ask is answered as it always was.
 */
export const NOTES_PARAM = 'notes'
export const NOTES_LATER = 'later'
/** `all`, or the ids of the notes wanted, with commas between. */
export const BODIES_PARAM = 'bodies'
const BODIES_ALL = 'all'
/** The most ids one read names: an address is not a body. More than that asks for all, as the app itself does (source/note_bodies.go · noteBodiesNamed). */
const BODIES_IDS_MAX = 40

export const asksLightCanvas = (params: URLSearchParams): boolean =>
  asksCanvasTag(params) && params.get(NOTES_PARAM) === NOTES_LATER

/** Which body this is: of its words alone, so the same after a restart, and on the client that wrote them. */
export function noteTag(content: string): string {
  return createHash('sha256').update(content).digest('base64url').slice(0, 16)
}

const isLongNote = (node: CanvasNode): node is NoteNodeData =>
  node.kind === 'note' && ((node as NoteNodeData).content ?? '').length > NOTE_WIRE_HEAD

// A node is replaced, never edited (store.ts · stateOf), so a note is cut and tagged once, whatever
// else on the canvas changes around it.
const cutNotes = new WeakMap<CanvasNode, NoteNodeData>()

function cutNote(note: NoteNodeData): NoteNodeData {
  const held = cutNotes.get(note)
  if (held) return held
  const cut = {
    ...note,
    content: note.content.slice(0, NOTE_WIRE_HEAD),
    contentBytes: note.content.length,
    contentTag: noteTag(note.content)
  }
  cutNotes.set(note, cut)
  return cut
}

const lights = new WeakMap<WorkspaceState, WorkspaceState>()

/** The canvas with its long notes cut; the canvas itself when it has none. Never mutates. */
export function lightCanvas(state: WorkspaceState): WorkspaceState {
  const held = lights.get(state)
  if (held) return held
  const light = state.nodes.some(isLongNote)
    ? { ...state, nodes: state.nodes.map((node) => (isLongNote(node) ? cutNote(node) : node)) }
    : state
  lights.set(state, light)
  return light
}

/** A stream's frame for a client that asked: light, under the tag of the whole canvas. */
export const lightTagged = (state: WorkspaceState): WorkspaceState & { tag: string } => ({
  ...lightCanvas(state),
  tag: canvasTag(state)
})

export interface NoteBody {
  tag: string
  content: string
}

/** The bodies a light canvas left out: all of them, or those of the notes named. Of this canvas only. */
export function noteBodies(state: WorkspaceState, asked: string): Record<string, NoteBody> {
  const ids = asked === BODIES_ALL ? null : asked.split(',').filter(Boolean)
  const wanted = ids === null || ids.length > BODIES_IDS_MAX ? null : new Set(ids)
  const bodies: Record<string, NoteBody> = {}
  for (const node of state.nodes) {
    if (!isLongNote(node) || (wanted !== null && !wanted.has(node.id))) continue
    bodies[node.id] = { tag: cutNote(node).contentTag as string, content: node.content }
  }
  return bodies
}
