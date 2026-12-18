// `cookrew browser fill/type` against a framework-controlled input.
//
// Live 2026-11-04: D1-Shots filled the Solis login e-mail, the field emptied
// itself before the next command and "Send Code" never enabled. React keeps a
// value tracker as an OWN `value` property on the element: a plain
// `el.value = x` writes through the tracker, so the following `input` event
// compares equal and onChange never fires — React's state stays empty and its
// next render puts the empty value back. Writing through the PROTOTYPE setter
// bypasses the tracker, which is how a real keystroke looks to React.
//
// The fake element below reproduces exactly that tracker contract, so the
// expression the engine evaluates is run for real (node:vm), not string-matched.
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { HeadlessBrowserCommandEngine } from '../src/main/headless-browser-command'
import type { HeadlessBrowserManager } from '../src/main/headless-browser-manager'
import type { BrowserNodeData } from '../src/shared/model'
import type { WorkspaceStore } from '../src/main/store'

function reactLikePage(): { context: Record<string, unknown>; changes: string[]; input: { value: string } } {
  const changes: string[] = []
  class HTMLElement {}
  class HTMLInputElement extends HTMLElement {
    raw = ''
    tracked = ''
    listeners: Record<string, Array<() => void>> = {}
    get value(): string { return this.raw }
    set value(next: string) { this.raw = next }
    focus(): void {}
    addEventListener(type: string, fn: () => void): void { (this.listeners[type] ??= []).push(fn) }
    dispatchEvent(event: { type: string }): boolean {
      for (const fn of this.listeners[event.type] ?? []) fn()
      return true
    }
  }
  class HTMLTextAreaElement extends HTMLElement {}
  class HTMLSelectElement extends HTMLElement {}
  const input = new HTMLInputElement()
  // React's inputValueTracking: an own accessor that records what was set.
  Object.defineProperty(input, 'value', {
    configurable: true,
    get(this: HTMLInputElement) { return this.raw },
    set(this: HTMLInputElement, next: string) { this.tracked = next; this.raw = next }
  })
  // React's onChange: fires only when the DOM value differs from the tracker.
  input.addEventListener('input', () => {
    if (input.raw !== input.tracked) {
      input.tracked = input.raw
      changes.push(input.raw)
    }
  })
  const document = { querySelector: () => input, activeElement: input, body: input }
  class Event { constructor(public type: string) {} }
  return {
    context: { document, Event, HTMLElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, Object },
    changes,
    input
  }
}

function engineOn(page: { context: Record<string, unknown> }): HeadlessBrowserCommandEngine {
  const node: BrowserNodeData = {
    kind: 'browser', id: 'b1', name: 'Login', url: 'https://example.test',
    tabs: [{ id: 't1', url: 'https://example.test', title: '' }], activeTabId: 't1',
    position: { x: 0, y: 0 }, size: { width: 720, height: 560 }
  }
  const instance = {
    evaluate: vi.fn((expression: string) => Promise.resolve(runInNewContext(expression, page.context))),
    beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn()))
  }
  return new HeadlessBrowserCommandEngine({
    store: { nodeByName: () => node, node: () => undefined } as unknown as WorkspaceStore,
    manager: { syncNode: vi.fn(() => Promise.resolve(instance)) } as unknown as HeadlessBrowserManager,
    addNode: (n) => n,
    updateNode: () => undefined,
    connectNodes: () => undefined
  })
}

describe('fill/type reach a framework-controlled input', () => {
  it('fill fires the framework change with the new value', async () => {
    const page = reactLikePage()
    await expect(engineOn(page).run(['fill', 'Login', '#email', 'owner@example.com'], 'agent')).resolves.toBe('Filled')
    expect(page.changes).toEqual(['owner@example.com'])
    expect(page.input.value).toBe('owner@example.com')
  })

  it('type appends and fires the framework change', async () => {
    const page = reactLikePage()
    const engine = engineOn(page)
    await engine.run(['fill', 'Login', '#email', 'owner@'], 'agent')
    await expect(engine.run(['type', 'Login', '#email', 'example.com'], 'agent')).resolves.toBe(
      'Typed (after 6 characters already in the field)'
    )
    expect(page.changes).toEqual(['owner@', 'owner@example.com'])
  })
})

// Live 2026-12-17: a liaison agent posted into Telegram Web while the owner had
// an unsent draft there; the sent message began with the draft. Telegram's box
// is a contenteditable div: `el.value = x` changed nothing on screen. This fake
// editor keeps its words the way a contenteditable does and answers execCommand
// at the selection, as the browser does.
function richTextPage(draft: string, opts: { refuses?: boolean } = {}) {
  const editor = {
    isContentEditable: true,
    text: draft,
    inputs: 0,
    get innerText(): string { return this.text },
    set textContent(next: string) { this.text = next },
    focus(): void {},
    dispatchEvent(): boolean { editor.inputs += 1; return true }
  }
  let range = { whole: false }
  const document = {
    querySelector: () => editor,
    createRange: () => {
      const r = { whole: false, selectNodeContents() { r.whole = true }, collapse() { r.whole = false } }
      return r
    },
    execCommand(command: string, _ui: boolean, value?: string): boolean {
      if (opts.refuses) return false
      if (command === 'delete' && range.whole) editor.text = ''
      if (command === 'insertText') editor.text = range.whole ? value ?? '' : editor.text + (value ?? '')
      editor.inputs += 1
      return true
    }
  }
  const getSelection = () => ({ removeAllRanges() {}, addRange(r: { whole: boolean }) { range = r } })
  class InputEvent { constructor(public type: string) {} }
  class Never {}
  return {
    editor,
    context: {
      document, window: { getSelection }, InputEvent, Event: InputEvent, Object,
      HTMLInputElement: Never, HTMLTextAreaElement: Never, HTMLSelectElement: Never
    }
  }
}

describe('fill/type reach a rich-text box (contenteditable)', () => {
  it('fill replaces an unsent draft and says it did', async () => {
    const page = richTextPage('owner draft')
    await expect(engineOn(page).run(['fill', 'Login', '.input-message-input', 'agent reply'], 'agent')).resolves.toBe(
      'Filled (replaced 11 characters that were in the field)'
    )
    expect(page.editor.text).toBe('agent reply')
  })

  it('fill into an empty box says only Filled', async () => {
    const page = richTextPage('')
    await expect(engineOn(page).run(['fill', 'Login', '.input-message-input', 'hi'], 'agent')).resolves.toBe('Filled')
    expect(page.editor.text).toBe('hi')
  })

  it('type goes after what is there and says so', async () => {
    const page = richTextPage('hello')
    await expect(engineOn(page).run(['type', 'Login', '.input-message-input', ' world'], 'agent')).resolves.toBe(
      'Typed (after 5 characters already in the field)'
    )
    expect(page.editor.text).toBe('hello world')
  })

  it('an editor that refuses insertText still ends up holding only the new words', async () => {
    const page = richTextPage('owner draft', { refuses: true })
    await engineOn(page).run(['fill', 'Login', '.input-message-input', 'agent reply'], 'agent')
    expect(page.editor.text).toBe('agent reply')
    expect(page.editor.inputs).toBeGreaterThan(0)
  })
})
