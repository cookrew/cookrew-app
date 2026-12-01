// A PICTURE THAT ARRIVES AFTER THE COPY IS DRAWN IS PUT IN PLACE (renderer/replica/replica-patch.ts).
import { describe, expect, it } from 'vitest'
import { patchCopy } from '../src/renderer/src/replica/replica-patch'
import type { ReplicaMirror } from '../src/renderer/src/replica/replica-node'

const A = 'aaaaaaa1'

class Element {
  readonly nodeType = 1
  isConnected = true
  readonly attrs = new Map<string, string>()
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }
}

/** A stylesheet as Chrome keeps it: rules by index, each serialized by cssText. */
class Sheet {
  rules: { cssText: string }[]
  constructor(...texts: string[]) {
    this.rules = texts.map((cssText) => ({ cssText }))
  }
  get cssRules(): { cssText: string }[] {
    return this.rules
  }
  insertRule(text: string, index: number): number {
    if (text.includes('BAD')) throw new Error('SyntaxError')
    this.rules = [...this.rules.slice(0, index), { cssText: text }, ...this.rules.slice(index)]
    return index
  }
  deleteRule(index: number): void {
    this.rules = this.rules.filter((_, at) => at !== index)
  }
}

const mirrorOf = (nodes: Record<number, unknown>): ReplicaMirror => ({ getId: () => -1, getNode: (id) => (nodes[id] ?? null) as Node | null })
const docOf = (...sheets: Sheet[]): Document => ({ styleSheets: sheets, adoptedStyleSheets: [] }) as unknown as Document

describe('patching the drawn copy', () => {
  it('sets each attribute on the node the recording names; a node that is gone is skipped', () => {
    const img = new Element()
    const gone = Object.assign(new Element(), { isConnected: false })
    const done = patchCopy(docOf(), mirrorOf({ 5: img, 6: gone }), {
      attributes: [
        { id: 5, name: 'src', value: 'blob:phone/1' },
        { id: 6, name: 'src', value: 'blob:phone/1' },
        { id: 7, name: 'src', value: 'blob:phone/1' }
      ],
      css: new Map()
    })
    expect(img.attrs.get('src')).toBe('blob:phone/1')
    expect(gone.attrs.size).toBe(0)
    expect(done.attributes).toBe(1)
  })

  it('rewrites the style rules that name an arrived ref in place, keeping every rule’s index', () => {
    const sheet = new Sheet('.a{color:red}', `.b{background-image:url("cookrewref:${A}")}`, '.c{color:blue}')
    const done = patchCopy(docOf(sheet), mirrorOf({}), { attributes: [], css: new Map([[A, 'blob:phone/1']]) })
    expect(sheet.rules.map((rule) => rule.cssText)).toEqual(['.a{color:red}', '.b{background-image:url("blob:phone/1")}', '.c{color:blue}'])
    expect(done.rules).toBe(1)
  })

  it('a rule the sheet will not take back is left as it was, never lost; a sheet that cannot be read is passed by', () => {
    const sheet = new Sheet(`.b{background:url(cookrewref:${A})} BAD`)
    const locked = Object.defineProperty(new Sheet(), 'cssRules', {
      get: () => {
        throw new Error('SecurityError')
      }
    })
    expect(() => patchCopy(docOf(locked, sheet), mirrorOf({}), { attributes: [], css: new Map([[A, 'blob:phone/1']]) })).not.toThrow()
    expect(sheet.rules.map((rule) => rule.cssText)).toEqual([`.b{background:url(cookrewref:${A})} BAD`])
  })

  it('no copy on screen: nothing happens', () => {
    expect(patchCopy(null, mirrorOf({}), { attributes: [{ id: 1, name: 'src', value: 'x' }], css: new Map([[A, 'blob:x']]) })).toEqual({ attributes: 0, rules: 0 })
  })
})
