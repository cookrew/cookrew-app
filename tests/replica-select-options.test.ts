// A PAYMENT SELECT'S OPTIONS ARE ALL ALIKE IN THE COPY (final review 2026-12-02: camelCase class, roving tabindex, inline style).
// shared/replica-sanitize.ts: an allowlist for the options and what is inside them, nothing for the shown copy.
import { describe, expect, it } from 'vitest'
import { ReplicaControls } from '../src/main/replica/replica-controls'
import { maskTree, sanitizeRecordedEvent, type RecorderEvent, type RecorderNode } from '../src/shared/replica-sanitize'

type Attrs = Record<string, string | boolean>
const el = (tagName: string, attributes: Attrs, id: number, childNodes: RecorderNode[] = []): RecorderNode => ({ type: 2, tagName, attributes, id, childNodes })
const tx = (textContent: string, id: number): RecorderNode => ({ type: 3, textContent, id })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })

/** Every way a page marks the chosen option without `selected`. */
const select = (): RecorderNode =>
  el('select', { autocomplete: 'billing cc-type', class: 'cardPicker' }, 10, [
    el('button', { class: 'trigger' }, 11, [el('selectedcontent', {}, 12, [el('img', { src: '/visa.svg', class: 'brand-visa', alt: 'Visa' }, 13), el('span', { class: 'brandVisa', style: 'color:#1a1f71' }, 14, [tx('Visa', 15)])])]),
    el('option', { value: 'amex', label: 'Amex', class: 'opt', tabindex: '-1', style: 'opacity:.6', id: 'o-amex', 'data-brand': 'amex', title: 'Amex' }, 20, [
      el('img', { src: '/amex.svg', alt: 'Amex', width: '24', height: '16', class: 'logo', style: 'display:inline' }, 21),
      el('span', { class: 'check', style: 'visibility:hidden' }, 22, [tx('Amex', 23)])
    ]),
    el('option', { value: 'visa', class: 'opt isSelected optionActive', tabindex: '0', style: 'background:#1a1f71;color:white', id: 'o-visa', 'data-brand': 'visa', disabled: false }, 30, [
      el('img', { src: '/visa.svg', alt: 'Visa', width: '24', height: '16', class: 'logo isChosen' }, 31),
      el('span', { class: 'check', style: 'visibility:visible' }, 32, [tx('Visa', 33)])
    ])
  ])

const find = (node: RecorderNode, id: number): RecorderNode | null => {
  if (node.id === id) return node
  for (const child of node.childNodes ?? []) {
    const hit = find(child, id)
    if (hit) return hit
  }
  return null
}

describe('the options of a payment select', () => {
  it('keep only value, label and disabled: no class, tabindex, style, id, data or title to tell the chosen one apart', () => {
    const out = maskTree(select())
    expect(find(out, 20)?.attributes).toEqual({ value: 'amex', label: 'Amex' })
    expect(find(out, 30)?.attributes).toEqual({ value: 'visa', disabled: false })
  })

  it('what is inside an option keeps its text and a picture’s source, nothing that styles it per option', () => {
    const out = maskTree(select())
    expect(find(out, 21)?.attributes).toEqual({ src: '/amex.svg', alt: 'Amex', width: '24', height: '16' })
    expect(find(out, 31)?.attributes).toEqual({ src: '/visa.svg', alt: 'Visa', width: '24', height: '16' })
    expect(find(out, 22)?.attributes).toEqual({})
    expect(find(out, 32)?.attributes).toEqual({})
    expect(find(out, 33)?.textContent).toBe('Visa')
  })

  it('every option looks the same: only its own value, label and content differ', () => {
    const out = maskTree(select())
    const shape = (id: number): string =>
      JSON.stringify(find(out, id), (key, value: unknown) =>
        ['value', 'label', 'disabled', 'textContent', 'src', 'alt', 'id'].includes(key) ? undefined : value
      )
    expect(shape(20)).toBe(shape(30))
  })

  it('the shown copy of the choice keeps no attribute at all (a brand class, a colour, a picture would name it)', () => {
    const out = maskTree(select())
    expect(find(out, 13)?.attributes).toEqual({})
    expect(find(out, 14)?.attributes).toEqual({})
    expect(JSON.stringify(find(out, 12))).not.toMatch(/visa|Visa|1a1f71/)
  })

  it('a script moving the choice by class, tabindex or style later is dropped the same way', () => {
    const controls = new ReplicaControls()
    const events: RecorderEvent[] = [
      { type: 2, data: { node: el('html', {}, 1, [el('body', {}, 2, [select()])]) } },
      mutation({
        attributes: [
          { id: 20, attributes: { class: 'opt isSelected', tabindex: '0', style: 'background:#000', 'data-brand': 'amex', label: 'Amex card' } },
          { id: 30, attributes: { class: 'opt', tabindex: '-1', style: null } },
          { id: 32, attributes: { style: 'visibility:hidden', class: 'checkOff' } },
          { id: 14, attributes: { class: 'brandAmex' } }
        ]
      })
    ]
    const [, changed] = events.map((event) => {
      controls.update(event)
      return sanitizeRecordedEvent(event, controls.lookup)
    })
    const out = (changed?.data as { attributes: { id: number; attributes: Record<string, unknown> }[] }).attributes
    expect(out.map((change) => change.attributes)).toEqual([{ label: 'Amex card' }, {}, {}, {}])
  })

  it('an ordinary select keeps its options’ look', () => {
    const plain = el('select', { name: 'color' }, 40, [el('option', { value: 'r', class: 'opt isSelected', tabindex: '0', style: 'color:red' }, 41)])
    expect(find(maskTree(plain), 41)?.attributes).toEqual({ value: 'r', class: 'opt isSelected', tabindex: '0', style: 'color:red' })
  })
})
