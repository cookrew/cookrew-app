/**
 * What the Mac says on a replica line, as the run tests feed it (replica-run-rig.ts): a hello, one gen
 * from its start, a change batch, and what the copy drew of them.
 */
import { snapshotChunks } from '../../src/shared/replica-wire'
import type { RecordedEvent } from '../../src/renderer/src/replica/replica-apply'
import { DOC_ID, type RunRig } from './replica-run-rig'

export const META = { type: 4, timestamp: 1, data: { href: '', width: 390, height: 700 } }

/** A full snapshot whose document holds one text: what a test reads back to know which copy was drawn. */
export const full = (text = ''): object => ({
  type: 2,
  timestamp: 1,
  data: { node: { type: 0, id: DOC_ID, childNodes: text === '' ? [] : [{ type: 3, id: 2, textContent: text }] }, initialOffset: { left: 0, top: 0 } }
})

export const hello = (gen: number): object => ({ t: 'rhello', v: 1, gen, title: 'p', vw: 390, vh: 700 })
export const textOp = (value: string): RecordedEvent => ({ type: 3, timestamp: 2, data: { source: 0, texts: [{ id: 9, value }], attributes: [], removes: [], adds: [] } })
export const mut = (gen: number, seq: number, value: string): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify([textOp(value)]) })
/** The snapshot chunks of one gen, its document holding `text`. */
export const chunksOf = (gen: number, text = ''): object[] => snapshotChunks(gen, JSON.stringify([META, full(text)]))
/** One gen from its start, as the Mac sends it on a line that opens or asks again. */
export const genFrom = (gen: number, text = ''): object[] => [hello(gen), ...chunksOf(gen, text)]

export const kinds = (r: RunRig): string[] =>
  r.phases.map((p) => (p.kind === 'picture' ? `picture ${p.reason}` : p.kind === 'native' ? `native ${p.gen}` : p.kind))
export const sentOf = (r: RunRig, t: string): object[] => r.socket().sent.filter((m) => m.t === t)
/** The text of each document the copy drew, in order (full snapshots only). */
export const drawnDocs = (r: RunRig): string[] =>
  r.drawn.flatMap((e) => (e.type === 2 ? [((e.data as { node: { childNodes: { textContent?: string }[] } }).node.childNodes[0]?.textContent ?? '')] : []))
/** The text of each change batch the copy drew, in order. */
export const drawnTexts = (r: RunRig): string[] =>
  r.drawn.flatMap((e) => (e.type === 3 ? ((e.data as { texts?: { value: string }[] }).texts ?? []).map((one) => one.value) : []))
