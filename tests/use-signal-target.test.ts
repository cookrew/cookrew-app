import { describe, expect, it } from 'vitest'
import { CENTER_OF } from '../src/main/headless-browser-command'

// Owner, 12-06: on the pinned page, which TODO each agent holds at a glance.
// A page names what an action holds with [data-use-target] + data-use-label;
// the cursor outlines that and its chip says it, instead of `input#act-L5 "…"`.

type Rect = { x: number; y: number; width: number; height: number }
type Fake = {
  id: string
  tagName: string
  rect: Rect
  attrs: Record<string, string>
  parent: Fake | null
  innerText?: string
  value?: string
}

function element(f: Fake): unknown {
  return {
    id: f.id,
    tagName: f.tagName,
    innerText: f.innerText ?? '',
    value: f.value ?? '',
    getBoundingClientRect: () => f.rect,
    getAttribute: (name: string) => f.attrs[name] ?? null,
    closest: (sel: string) => {
      const attr = /^\[([a-z-]+)\]$/.exec(sel)?.[1]
      for (let at: Fake | null = f; at; at = at.parent) if (attr && attr in at.attrs) return element(at)
      return null
    }
  }
}

function centerIn(input: Fake): Record<string, unknown> | null {
  const document = { querySelector: () => element(input), querySelectorAll: () => [] }
  return new Function('document', 'innerWidth', 'innerHeight', `return ${CENTER_OF('#act-L5')}`)(document, 1000, 500)
}

const input = (row: Fake | null): Fake => ({
  id: 'act-L5',
  tagName: 'INPUT',
  rect: { x: 760, y: 190, width: 200, height: 20 },
  attrs: { 'aria-label': 'Command for L5: Name: claim' },
  parent: row
})

describe('a page names what an action holds', () => {
  it('outlines the named row and says its label; the point stays on the input', () => {
    const row: Fake = {
      id: 'L5',
      tagName: 'DIV',
      rect: { x: 40, y: 180, width: 920, height: 40 },
      attrs: { 'data-use-target': '', 'data-use-label': '  L5 ·  Fix   the login ' },
      parent: null
    }
    const at = centerIn(input(row))
    expect(at).toMatchObject({
      x: 860,
      y: 200,
      box: { x: 40, y: 180, width: 920, height: 40 },
      label: 'L5 · Fix the login',
      own: true
    })
  })

  it('a page that names nothing keeps the element and its selector words', () => {
    const at = centerIn(input(null))
    expect(at).toMatchObject({ box: { x: 760, y: 190, width: 200, height: 20 }, own: false })
    expect(at?.label).toBe('input#act-L5 "Command for L5: Name: claim"')
  })

  it('a named target with an empty label is not a hold', () => {
    const row: Fake = { id: 'L5', tagName: 'DIV', rect: { x: 0, y: 0, width: 1, height: 1 }, attrs: { 'data-use-target': '' }, parent: null }
    expect(centerIn(input(row))).toMatchObject({ box: { x: 760, y: 190 }, own: false })
  })
})
