// The layout list's deltas and its strict readers (shared/layout-list.ts, layout-list-read.ts).
import { describe, expect, it } from 'vitest'
import { applyLayoutDelta, diffLayoutLists, emptyLayoutDelta, type LayoutEntry, type LayoutList } from '../src/shared/layout-list'
import { LAYOUT_ENTRIES_MAX, readLayoutDelta, readLayoutList } from '../src/shared/layout-list-read'

const entry = (n: number, y: number, text = `t${n}`): LayoutEntry => ({ n, o: [[6, 0, y, 100, 20, text, 0, '#000000', 0, 0]] })
const list = (entries: LayoutEntry[], extra: Partial<LayoutList> = {}): LayoutList => ({
  v: 1, bg: '#ffffff', vw: 390, vh: 844, dpr: 3, docW: 390, docH: 2000, sx: 0, sy: 0, fonts: [['400 16px Arial', 0]], imgs: [], svgs: [], stick: [], e: entries, ...extra
})
const roundTrip = (a: LayoutList, b: LayoutList): LayoutList => {
  const delta = readLayoutDelta(JSON.parse(JSON.stringify(diffLayoutLists(a, b))))
  expect(delta).not.toBeNull()
  const applied = applyLayoutDelta(a, delta!)
  expect(applied).not.toBeNull()
  return applied!.list
}

describe('deltas keyed by node', () => {
  it('a changed entry is one upsert, and the order stays null', () => {
    const a = list([entry(1, 0), entry(2, 20), entry(3, 40)])
    const b = list([entry(1, 0), entry(2, 20, 'changed'), entry(3, 40)])
    const delta = diffLayoutLists(a, b)
    expect(delta.up.map((e) => e.n)).toEqual([2])
    expect(delta.ord).toBeNull()
    expect(roundTrip(a, b)).toEqual(b)
  })

  it('an inserted entry costs its id in the order, not the whole order', () => {
    const a = list(Array.from({ length: 50 }, (_, i) => entry(i + 1, i * 20)))
    const b = list([...a.e.slice(0, 25), entry(999, 1), ...a.e.slice(25)])
    const delta = diffLayoutLists(a, b)
    expect(delta.ord).toEqual([[0, 25], 999, [25, 25]])
    expect(roundTrip(a, b)).toEqual(b)
  })

  it('removals, reorders, new fonts and scalars round-trip', () => {
    const a = list([entry(1, 0), entry(2, 20), entry(3, 40)])
    const b = list([entry(3, 40), entry(1, 0)], { sy: 120, docH: 3000, fonts: [['400 16px Arial', 0], ['700 20px Georgia', 1]] })
    const delta = diffLayoutLists(a, b)
    expect(delta.rm).toEqual([2])
    expect(delta.sy).toBe(120)
    expect(roundTrip(a, b)).toEqual(b)
  })

  it('nothing changed is an empty delta', () => {
    const a = list([entry(1, 0)])
    expect(emptyLayoutDelta(diffLayoutLists(a, list([entry(1, 0)])))).toBe(true)
  })

  it('a delta that does not fit the list it is applied to is refused (the phone asks again)', () => {
    const a = list([entry(1, 0)])
    expect(applyLayoutDelta(a, { up: [], rm: [], ord: [[0, 5]], fonts: [], imgs: [], svgs: [] })).toBeNull()
    expect(applyLayoutDelta(a, { up: [], rm: [], ord: [77], fonts: [], imgs: [], svgs: [] })).toBeNull()
  })
})

describe('strict readers', () => {
  it('a well-formed list is read as it is', () => {
    const a = list([entry(1, 0), { n: 2, o: [[1, 0, 0, 10, 10, '#ff0000', [1, 2, 3, 4]]], g: 1, c: [0, 0, 10, 10], a: 0.5, h: 'd' }])
    expect(readLayoutList(JSON.parse(JSON.stringify(a)))).toEqual(a)
  })

  it('refuses unknown op kinds, nested values, bad ids, hints, sizes and too many entries', () => {
    const bad = (e: unknown): boolean => readLayoutList({ ...list([]), e: [e] }) === null
    expect(bad({ n: 1, o: [[7, 0, 0, 1, 1]] })).toBe(true)
    expect(bad({ n: 1, o: [[1, 0, 0, 1, 1, { x: 1 }]] })).toBe(true)
    expect(bad({ n: 1, o: [[1, 0, 0, 1, 1, [[1]]]] })).toBe(true)
    expect(bad({ n: 0, o: [] })).toBe(true)
    expect(bad({ n: 1, o: [], h: 'x' })).toBe(true)
    expect(bad({ n: 1, o: [[1, 0, 0, Infinity, 1]] })).toBe(true)
    expect(bad({ n: 1, o: [[6, 0, 0, 1, 1, 'x'.repeat(70_000)]] })).toBe(true)
    expect(readLayoutList({ ...list([]), e: Array.from({ length: LAYOUT_ENTRIES_MAX + 1 }, (_, i) => ({ n: i + 1, o: [] })) })).toBeNull()
  })

  it('an image record carries an id, a size and an image type only (never an address)', () => {
    expect(readLayoutList({ ...list([]), imgs: [[1, 10, 'image/png']] })).not.toBeNull()
    expect(readLayoutList({ ...list([]), imgs: [[1, 10, 'https://example.com/a.png']] })).toBeNull()
    expect(readLayoutList({ ...list([]), imgs: [[1, 'img/a.png', 10, 'image/png']] })).toBeNull()
  })
})
