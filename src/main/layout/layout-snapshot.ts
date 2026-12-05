/**
 * A DOMSNAPSHOT, READ STRICTLY AND INDEXED (DOMSnapshot.captureSnapshot).
 *
 * What Chrome returns is checked for shape and size before anything reads it:
 * a snapshot past LAYOUT_NODES_MAX nodes, or one whose arrays do not line up,
 * is refused (the card is then the picture). Facts measured in real Chrome
 * (layout-snapshot-real-chrome.integration.test.ts and the probe of
 * 2026-12-03):
 *
 *   - shadow roots, open AND closed and nested, are part of their document's
 *     node tree (a shadow root node whose parent is its host), with their
 *     fields' values and their text;
 *   - a same-origin frame, a srcdoc frame and an about:blank frame are each a
 *     document of their own in `documents`, linked by contentDocumentIndex;
 *   - a cross-site frame and a sandboxed frame (out of process) are not there
 *     at all.
 *
 * Retina: a headful Chrome reports geometry multiplied by the host's scale
 * even under a metrics override (the spike's live loop); geometryScale reads
 * the factor from the root's box and normalizeScale divides it out.
 */

/** A snapshot with more nodes than this (all documents) is not converted. */
export const LAYOUT_NODES_MAX = 120_000
/** Strings in the table, at most. */
export const LAYOUT_SNAPSHOT_STRINGS_MAX = 400_000

export interface RareStrings {
  readonly index: readonly number[]
  readonly value: readonly number[]
}

export interface SnapshotNodes {
  readonly parentIndex: readonly number[]
  readonly nodeType: readonly number[]
  readonly nodeName: readonly number[]
  readonly nodeValue: readonly number[]
  readonly backendNodeId: readonly number[]
  readonly attributes: readonly (readonly number[])[]
  readonly inputValue?: RareStrings
  readonly textValue?: RareStrings
  readonly currentSourceURL?: RareStrings
  readonly shadowRootType?: RareStrings
  readonly pseudoType?: RareStrings
  readonly contentDocumentIndex?: { readonly index: readonly number[]; readonly value: readonly number[] }
  readonly inputChecked?: { readonly index: readonly number[] }
  readonly optionSelected?: { readonly index: readonly number[] }
}

export interface SnapshotLayout {
  readonly nodeIndex: readonly number[]
  readonly styles: readonly (readonly number[])[]
  readonly bounds: readonly (readonly number[])[]
  readonly text: readonly number[]
  readonly paintOrders?: readonly number[]
  readonly scrollRects?: readonly (readonly number[])[]
}

export interface SnapshotTextBoxes {
  readonly layoutIndex: readonly number[]
  readonly bounds: readonly (readonly number[])[]
  readonly start: readonly number[]
  readonly length: readonly number[]
}

export interface SnapshotDocument {
  readonly nodes: SnapshotNodes
  readonly layout: SnapshotLayout
  readonly textBoxes: SnapshotTextBoxes
  readonly scrollOffsetX: number
  readonly scrollOffsetY: number
  readonly contentWidth: number
  readonly contentHeight: number
}

export interface Snapshot {
  readonly documents: readonly SnapshotDocument[]
  readonly strings: readonly string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const numbers = (value: unknown): value is number[] => Array.isArray(value)
const sameLength = (length: number, ...lists: unknown[]): boolean => lists.every((list) => Array.isArray(list) && list.length === length)

function readDocument(raw: unknown): SnapshotDocument | null {
  if (!isRecord(raw) || !isRecord(raw.nodes) || !isRecord(raw.layout) || !isRecord(raw.textBoxes)) return null
  const nodes = raw.nodes as unknown as SnapshotNodes
  const layout = raw.layout as unknown as SnapshotLayout
  const boxes = raw.textBoxes as unknown as SnapshotTextBoxes
  if (!numbers(nodes.parentIndex)) return null
  const count = nodes.parentIndex.length
  if (!sameLength(count, nodes.nodeType, nodes.nodeName, nodes.nodeValue, nodes.backendNodeId, nodes.attributes)) return null
  if (!numbers(layout.nodeIndex) || !sameLength(layout.nodeIndex.length, layout.styles, layout.bounds, layout.text)) return null
  if (!numbers(boxes.layoutIndex) || !sameLength(boxes.layoutIndex.length, boxes.bounds, boxes.start, boxes.length)) return null
  const finite = [raw.scrollOffsetX, raw.scrollOffsetY, raw.contentWidth, raw.contentHeight].every(
    (value) => typeof value === 'number' && Number.isFinite(value)
  )
  if (!finite) return null
  return {
    nodes,
    layout,
    textBoxes: boxes,
    scrollOffsetX: raw.scrollOffsetX as number,
    scrollOffsetY: raw.scrollOffsetY as number,
    contentWidth: raw.contentWidth as number,
    contentHeight: raw.contentHeight as number
  }
}

/** The capture's answer as a Snapshot, or null when it is not one or is too big. */
export function readSnapshot(raw: unknown): Snapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.documents) || !Array.isArray(raw.strings)) return null
  if (raw.strings.length > LAYOUT_SNAPSHOT_STRINGS_MAX || !raw.strings.every((s) => typeof s === 'string')) return null
  const documents: SnapshotDocument[] = []
  let total = 0
  for (const one of raw.documents) {
    const doc = readDocument(one)
    if (doc === null) return null
    total += doc.nodes.parentIndex.length
    if (total > LAYOUT_NODES_MAX) return null
    documents.push(doc)
  }
  return documents.length === 0 ? null : { documents, strings: raw.strings as string[] }
}

/** The factor between the snapshot's geometry and CSS px: the root element's box width over the viewport width. */
export function geometryScale(snap: Snapshot, viewportWidth: number): number {
  const doc = snap.documents[0]
  const li = doc.layout.nodeIndex.findIndex((n) => snap.strings[doc.nodes.nodeName[n]] === 'HTML')
  if (li < 0 || !(viewportWidth > 0)) return 1
  const k = (doc.layout.bounds[li]?.[2] ?? viewportWidth) / viewportWidth
  // Only the host scales a headful Chrome is known to report: anything else is the page's own width.
  return Math.abs(k - 2) < 0.05 || Math.abs(k - 3) < 0.05 ? Math.round(k) : 1
}

/** A copy with every rect divided by k (fonts are CSS px already). */
export function normalizeScale(snap: Snapshot, k: number): Snapshot {
  if (!k || Math.abs(k - 1) < 0.01) return snap
  const div = (rect: readonly number[]): number[] => rect.map((value) => value / k)
  const documents = snap.documents.map((doc) => ({
    ...doc,
    layout: {
      ...doc.layout,
      bounds: doc.layout.bounds.map(div),
      ...(doc.layout.scrollRects ? { scrollRects: doc.layout.scrollRects.map(div) } : {})
    },
    textBoxes: { ...doc.textBoxes, bounds: doc.textBoxes.bounds.map(div) },
    contentWidth: doc.contentWidth / k,
    contentHeight: doc.contentHeight / k,
    scrollOffsetX: doc.scrollOffsetX / k,
    scrollOffsetY: doc.scrollOffsetY / k
  }))
  return { ...snap, documents }
}

const rareMap = (rare: RareStrings | undefined): Map<number, number> => {
  const map = new Map<number, number>()
  if (rare) rare.index.forEach((node, k) => map.set(node, rare.value[k]))
  return map
}

export type DocumentIndex = ReturnType<typeof indexDocument>

/** One document indexed: attributes, rare fields, layout and text boxes by node, children by node. */
export function indexDocument(snap: Snapshot, docIndex = 0) {
  const doc = snap.documents[docIndex]
  const S = snap.strings
  const str = (i: number | undefined): string => (i === undefined || i < 0 ? '' : (S[i] ?? ''))
  const N = doc.nodes
  const L = doc.layout
  const count = N.parentIndex.length
  const attrsOf = (n: number, lower = true): Record<string, string> => {
    const list = N.attributes[n] ?? []
    const out: Record<string, string> = {}
    for (let k = 0; k + 1 < list.length; k += 2) out[lower ? str(list[k]).toLowerCase() : str(list[k])] = str(list[k + 1])
    return out
  }
  const layoutOf = new Map<number, number>()
  const layoutsOf = new Map<number, number[]>()
  L.nodeIndex.forEach((n, li) => {
    if (!layoutOf.has(n)) layoutOf.set(n, li)
    const all = layoutsOf.get(n)
    if (all) all.push(li)
    else layoutsOf.set(n, [li])
  })
  const boxesOf = new Map<number, number[]>()
  doc.textBoxes.layoutIndex.forEach((li, k) => {
    const list = boxesOf.get(li)
    if (list) list.push(k)
    else boxesOf.set(li, [k])
  })
  const children: number[][] = Array.from({ length: count }, () => [])
  for (let n = 0; n < count; n += 1) {
    const p = N.parentIndex[n]
    if (p >= 0 && p < count) children[p].push(n)
  }
  return {
    doc,
    S,
    str,
    N,
    L,
    count,
    attrsOf,
    layoutOf,
    layoutsOf,
    boxesOf,
    children,
    name: (n: number): string => str(N.nodeName[n]),
    inputValue: rareMap(N.inputValue),
    textValue: rareMap(N.textValue),
    currentSrc: rareMap(N.currentSourceURL),
    pseudoType: rareMap(N.pseudoType),
    checked: new Set(N.inputChecked?.index ?? []),
    selected: new Set(N.optionSelected?.index ?? [])
  }
}
