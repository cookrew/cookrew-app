/**
 * A DOMSnapshot.captureSnapshot answer built from a small tree, for the layout
 * stream's unit tests (the real thing is exercised in the real-Chrome suites).
 * Every node gets a backendNodeId (counting across documents); an element or a
 * text node with a `box` gets a layout object, text nodes one text box over all
 * their text.
 */
import { LAYOUT_STYLES, type LayoutStyle } from '../../src/main/layout/layout-css'

export interface FakeNode {
  readonly tag?: string
  readonly text?: string
  readonly attrs?: Record<string, string>
  /** inputValue (a field's live value). */
  readonly value?: string
  /** textValue (a textarea's). */
  readonly textValue?: string
  readonly box?: readonly [number, number, number, number]
  readonly style?: Partial<Record<LayoutStyle, string>>
  readonly children?: readonly FakeNode[]
  /** This node is a shadow root of its parent. */
  readonly shadow?: 'open' | 'closed'
  /** An iframe's document (its index in the documents given). */
  readonly contentDocument?: number
}

const DEFAULTS: Partial<Record<LayoutStyle, string>> = {
  display: 'block',
  visibility: 'visible',
  opacity: '1',
  position: 'static',
  top: 'auto',
  'overflow-x': 'visible',
  'overflow-y': 'visible',
  color: 'rgb(0, 0, 0)',
  '-webkit-text-fill-color': 'rgb(0, 0, 0)',
  '-webkit-text-security': 'none',
  'font-family': 'Arial',
  'font-size': '16px',
  'font-weight': '400',
  'font-style': 'normal',
  'letter-spacing': 'normal',
  'text-decoration-line': 'none',
  'background-color': 'rgba(0, 0, 0, 0)',
  'background-image': 'none',
  'box-shadow': 'none',
  'border-top-style': 'none',
  'border-right-style': 'none',
  'border-bottom-style': 'none',
  'border-left-style': 'none',
  'border-top-width': '0px',
  'border-right-width': '0px',
  'border-bottom-width': '0px',
  'border-left-width': '0px',
  'padding-top': '0px',
  'padding-right': '0px',
  'padding-bottom': '0px',
  'padding-left': '0px',
  'object-fit': 'fill',
  'object-position': '50% 50%',
  cursor: 'auto'
}

export function fakeSnapshot(documents: readonly FakeNode[]): { documents: unknown[]; strings: string[] } {
  const strings: string[] = []
  const index = new Map<string, number>()
  const s = (text: string): number => {
    const known = index.get(text)
    if (known !== undefined) return known
    strings.push(text)
    index.set(text, strings.length - 1)
    return strings.length - 1
  }
  let backend = 1
  const docs = documents.map((root) => {
    const nodes = {
      parentIndex: [] as number[],
      nodeType: [] as number[],
      nodeName: [] as number[],
      nodeValue: [] as number[],
      backendNodeId: [] as number[],
      attributes: [] as number[][],
      inputValue: { index: [] as number[], value: [] as number[] },
      textValue: { index: [] as number[], value: [] as number[] },
      shadowRootType: { index: [] as number[], value: [] as number[] },
      contentDocumentIndex: { index: [] as number[], value: [] as number[] }
    }
    const layout = { nodeIndex: [] as number[], styles: [] as number[][], bounds: [] as number[][], text: [] as number[], paintOrders: [] as number[] }
    const textBoxes = { layoutIndex: [] as number[], bounds: [] as number[][], start: [] as number[], length: [] as number[] }
    const visit = (node: FakeNode, parent: number): void => {
      const n = nodes.parentIndex.length
      const isText = node.text !== undefined
      nodes.parentIndex.push(parent)
      nodes.nodeType.push(isText ? 3 : node.shadow ? 11 : 1)
      nodes.nodeName.push(s(isText ? '#text' : node.shadow ? '#document-fragment' : (node.tag ?? 'DIV')))
      nodes.nodeValue.push(isText ? s(node.text as string) : -1)
      nodes.backendNodeId.push(backend++)
      nodes.attributes.push(Object.entries(node.attrs ?? {}).flatMap(([k, v]) => [s(k), s(v)]))
      if (node.value !== undefined) {
        nodes.inputValue.index.push(n)
        nodes.inputValue.value.push(s(node.value))
      }
      if (node.textValue !== undefined) {
        nodes.textValue.index.push(n)
        nodes.textValue.value.push(s(node.textValue))
      }
      if (node.shadow) {
        nodes.shadowRootType.index.push(n)
        nodes.shadowRootType.value.push(s(node.shadow))
      }
      if (node.contentDocument !== undefined) {
        nodes.contentDocumentIndex.index.push(n)
        nodes.contentDocumentIndex.value.push(node.contentDocument)
      }
      if (node.box) {
        const li = layout.nodeIndex.length
        layout.nodeIndex.push(n)
        const style = { ...DEFAULTS, ...(node.style ?? {}) }
        layout.styles.push(LAYOUT_STYLES.map((name) => s(style[name] ?? '')))
        layout.bounds.push([...node.box])
        layout.text.push(isText ? s(node.text as string) : -1)
        layout.paintOrders.push(li)
        if (isText) {
          textBoxes.layoutIndex.push(li)
          textBoxes.bounds.push([...node.box])
          textBoxes.start.push(0)
          textBoxes.length.push((node.text as string).length)
        }
      }
      for (const child of node.children ?? []) visit(child, n)
    }
    visit(root, -1)
    return { nodes, layout, textBoxes, scrollOffsetX: 0, scrollOffsetY: 0, contentWidth: 390, contentHeight: 2000 }
  })
  return { documents: docs, strings }
}

/** A plain page: <HTML><BODY>…children</BODY></HTML> at a 390 px viewport. */
export function page(...children: FakeNode[]): FakeNode {
  return { tag: 'HTML', box: [0, 0, 390, 2000], children: [{ tag: 'BODY', box: [0, 0, 390, 2000], children }] }
}

export const text = (value: string, y = 0): FakeNode => ({ text: value, box: [8, y, 300, 20] })
export const input = (attrs: Record<string, string>, value: string, y = 100): FakeNode => ({ tag: 'INPUT', attrs, value, box: [8, y, 200, 30] })
