// A REF THE PHONE DOES NOT HOLD YET IS DRAWN AS A HARMLESS PLACEHOLDER (renderer/replica/replica-placeholder.ts).
import { describe, expect, it } from 'vitest'
import { drawAttribute, placehold, REPLICA_PLACEHOLDER_IMAGE } from '../src/renderer/src/replica/replica-placeholder'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'

const A = 'aaaaaaa1'
const B = 'bbbbbbb2'
const held = (map: Record<string, string>) => (ref: string): string | null => map[ref] ?? null
const none = held({})

describe('one attribute, drawn with what the phone holds', () => {
  it('a picture’s src that is a ref becomes a 1x1 transparent data: image, then its blob: URL', () => {
    expect(drawAttribute('src', `cookrewref:${A}`, none)).toBe(REPLICA_PLACEHOLDER_IMAGE)
    expect(REPLICA_PLACEHOLDER_IMAGE).toMatch(/^data:image\/gif;base64,/)
    expect(drawAttribute('src', `cookrewref:${A}`, held({ [A]: 'blob:phone/1' }))).toBe('blob:phone/1')
    expect(drawAttribute('poster', `cookrewref:${A}`, none)).toBe(REPLICA_PLACEHOLDER_IMAGE)
    expect(drawAttribute('xlink:href', `cookrewref:${A}`, none)).toBe(REPLICA_PLACEHOLDER_IMAGE)
  })

  it('a ref in an inline style is `none` (the box keeps its size), its blob: URL once held', () => {
    const style = `width:40px;background:url(cookrewref:${A}) no-repeat;mask-image:url("cookrewref:${B}")`
    expect(drawAttribute('style', style, none)).toBe('width:40px;background:none no-repeat;mask-image:none')
    expect(drawAttribute('style', style, held({ [A]: 'blob:phone/1' }))).toBe('width:40px;background:url(blob:phone/1) no-repeat;mask-image:none')
  })

  it('a srcset keeps the candidates the phone holds; with none held it is empty, so the src is used', () => {
    const srcset = `cookrewref:${A} 1x, cookrewref:${B} 2x`
    expect(drawAttribute('srcset', srcset, none)).toBe('')
    expect(drawAttribute('srcset', srcset, held({ [B]: 'blob:phone/2' }))).toBe('blob:phone/2 2x')
    expect(drawAttribute('srcset', srcset, held({ [A]: 'blob:a', [B]: 'blob:b' }))).toBe('blob:a 1x, blob:b 2x')
  })

  it('a stylesheet rrweb inlined keeps its ref text (a rule is patched once the blob comes)', () => {
    expect(drawAttribute('_cssText', `.b{background:url(cookrewref:${A})}`, none)).toBe(`.b{background:url(cookrewref:${A})}`)
  })
})

describe('a step’s events, placeheld', () => {
  const full = (attributes: Record<string, string>, text?: string): RecordedEvent => ({
    type: 2,
    timestamp: 1,
    data: {
      node: {
        type: 0,
        id: 1,
        childNodes: [
          { type: 2, id: 5, tagName: 'img', attributes, childNodes: [] },
          { type: 2, id: 6, tagName: 'style', attributes: {}, childNodes: text === undefined ? [] : [{ type: 3, id: 7, textContent: text, isStyle: true }] }
        ]
      }
    }
  })

  it('draws every ref the phone lacks as a placeholder, names a site per attribute, and keeps style text as it came', () => {
    const css = `.b{background:url(cookrewref:${B})}`
    const placed = placehold([full({ src: `cookrewref:${A}`, alt: 'x' }, css)], none)
    const text = JSON.stringify(placed.events)
    expect(text).toContain(REPLICA_PLACEHOLDER_IMAGE)
    expect(text).not.toContain(`cookrewref:${A}`)
    expect(text).toContain(css)
    expect(placed.sites).toEqual([{ id: 5, name: 'src', raw: `cookrewref:${A}`, refs: [A] }])
    expect([...placed.named].sort()).toEqual([A, B])
    expect([...placed.css]).toEqual([B])
    expect(placed.touched).toEqual(expect.arrayContaining(['5:src', '5:alt']))
  })

  it('what the phone holds is drawn as its blob: URL everywhere, style text included, and needs no site', () => {
    const placed = placehold([full({ src: `cookrewref:${A}` }, `.b{background:url(cookrewref:${A})}`)], held({ [A]: 'blob:phone/1' }))
    const text = JSON.stringify(placed.events)
    expect(text).not.toContain('cookrewref:')
    expect(text.match(/blob:phone\/1/g)).toHaveLength(2)
    expect(placed.sites).toEqual([])
    expect([...placed.css]).toEqual([])
    expect([...placed.named]).toEqual([A])
  })

  it('a batch’s attribute change and added node are sites under their own ids; events with no ref are handed back as they came', () => {
    const batch: RecordedEvent = {
      type: 3,
      timestamp: 2,
      data: {
        source: 0,
        adds: [{ parentId: 1, nextId: null, node: { type: 2, id: 9, tagName: 'img', attributes: { src: `cookrewref:${A}` }, childNodes: [] } }],
        attributes: [{ id: 4, attributes: { style: `background-image:url(cookrewref:${B})` } }],
        removes: [],
        texts: []
      }
    }
    const placed = placehold([batch], none)
    expect(placed.sites).toEqual([
      { id: 9, name: 'src', raw: `cookrewref:${A}`, refs: [A] },
      { id: 4, name: 'style', raw: `background-image:url(cookrewref:${B})`, refs: [B] }
    ])
    expect(JSON.stringify(placed.events)).toContain('background-image:none')
    const plain: RecordedEvent[] = [{ type: 3, timestamp: 3, data: { source: 3, id: 1, x: 0, y: 5 } }]
    expect(placehold(plain, none).events).toBe(plain)
  })
})
