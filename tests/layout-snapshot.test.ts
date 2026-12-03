// A snapshot read strictly, and a Retina host's x2 geometry normalized (main/layout/layout-snapshot.ts).
import { describe, expect, it } from 'vitest'
import { LAYOUT_NODES_MAX, geometryScale, normalizeScale, readSnapshot } from '../src/main/layout/layout-snapshot'
import { fakeSnapshot, page, text } from './support/layout-snapshot-fixture'

describe('the snapshot', () => {
  it('is read when its arrays line up, refused when they do not or when it is too big', () => {
    expect(readSnapshot(fakeSnapshot([page(text('a'))]))).not.toBeNull()
    const raw = fakeSnapshot([page(text('a'))]) as { documents: { nodes: { nodeType: number[] } }[] }
    raw.documents[0].nodes.nodeType.pop()
    expect(readSnapshot(raw)).toBeNull()
    expect(readSnapshot({ documents: [], strings: [] })).toBeNull()
    const huge = { documents: [{ ...fakeSnapshot([page()]).documents[0] as object, nodes: { parentIndex: new Array(LAYOUT_NODES_MAX + 1).fill(-1) } }], strings: [] }
    expect(readSnapshot(huge)).toBeNull()
  })

  it('a headful Retina capture (root box twice the viewport) is divided back to CSS px; a wide page is not', () => {
    const snap = readSnapshot(fakeSnapshot([page(text('a', 40))]))!
    expect(geometryScale(snap, 390)).toBe(1)
    expect(geometryScale(snap, 195)).toBe(2)
    expect(geometryScale(snap, 300)).toBe(1)
    const half = normalizeScale(snap, 2)
    expect(half.documents[0].textBoxes.bounds[0]).toEqual([4, 20, 150, 10])
    expect(half.documents[0].contentHeight).toBe(1000)
  })
})
