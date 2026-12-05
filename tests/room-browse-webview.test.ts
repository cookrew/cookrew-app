// A MEMBER'S BROWSER ACTION ON A SANDBOX WITH NO HEADLESS CHROME (prod QA 0.7.9, 2026-12-05): every
// Cookrew Cloud sandbox draws its pages in the window's <webview>s (its template installs no Chrome,
// so interactiveBrowserEnabled() is false), and the room's browse route only ever drove a headless
// page: a granted member's GO, press, typing and keys all answered 409 browser_unavailable. The
// action, still checked by main exactly as before, now reaches the card's webview through the
// renderer's browser engine, the one `cookrew browser navigate` already uses there.
import { describe, expect, it, vi } from 'vitest'
import { memberBrowser, type BrowsePage } from '../src/main/room/room-browse'
import { memberWebviewSteps, runMemberWebview, type MemberWebview } from '../src/renderer/src/room-browse-webview'
import type { BrowserNodeData } from '../src/shared/model'
import type { MemberBrowse } from '../src/shared/room-cards'

const card = (url = 'https://example.com/'): BrowserNodeData =>
  ({ kind: 'browser', id: 'b-docs', name: 'Docs', url, tabs: [{ id: 't1', url, title: '' }], activeTabId: 't1', position: { x: 0, y: 0 }, size: { width: 720, height: 560 } }) as BrowserNodeData

function headlessPage(): BrowsePage & { sent: string[] } {
  const sent: string[] = []
  return { sent, viewport: { width: 800, height: 600 }, dispatchInput: (method) => void sent.push(method), navigate: async (url) => void sent.push(`navigate ${url}`) }
}

describe('which page a member’s action goes to', () => {
  it('a webview page (no headless Chrome here) is sent to the renderer, by card id, as the checked action', async () => {
    const renderer = vi.fn(async () => 'done')
    const headless = vi.fn(async () => headlessPage())
    const browse = memberBrowser({ pagesHeadless: () => false, headless, renderer })
    const go: MemberBrowse = { kind: 'navigate', url: 'https://www.wikipedia.org/' }
    expect(await browse(card(), go)).toBe('done')
    expect(renderer).toHaveBeenCalledWith('b-docs', go)
    expect(headless).not.toHaveBeenCalled()
    expect(await browse(card(), { kind: 'click', x: 0.5, y: 0.25 })).toBe('done')
    expect(renderer).toHaveBeenLastCalledWith('b-docs', { kind: 'click', x: 0.5, y: 0.25 })
  })

  it('an address outside the room never leaves main, whichever page draws the card', async () => {
    const renderer = vi.fn(async () => 'done')
    const browse = memberBrowser({ pagesHeadless: () => false, headless: async () => headlessPage(), renderer })
    expect(await browse(card(), { kind: 'navigate', url: 'http://127.0.0.1:3430/' })).toBe('bad_address')
    expect(await browse(card(), { kind: 'navigate', url: 'file:///etc/passwd' })).toBe('bad_address')
    expect(renderer).not.toHaveBeenCalled()
  })

  it('a webview that is not there (its workspace not shown, no window) is unavailable, said as such', async () => {
    const browse = memberBrowser({ pagesHeadless: () => false, headless: async () => headlessPage(), renderer: async () => Promise.reject(new Error("Browser 'b-docs' has no mounted tab yet")) })
    expect(await browse(card(), { kind: 'scroll', dy: 200 })).toBe('unavailable')
  })

  it('a headless page is driven by main as before, and the renderer is not asked', async () => {
    const renderer = vi.fn(async () => 'done')
    const page = headlessPage()
    const browse = memberBrowser({ pagesHeadless: () => true, headless: async () => page, renderer })
    expect(await browse(card(), { kind: 'navigate', url: 'https://www.wikipedia.org/' })).toBe('done')
    expect(await browse(card(), { kind: 'click', x: 0.5, y: 0.5 })).toBe('done')
    expect(page.sent[0]).toBe('navigate https://www.wikipedia.org/')
    expect(page.sent).toContain('Input.dispatchMouseEvent')
    expect(renderer).not.toHaveBeenCalled()
    const none = memberBrowser({ pagesHeadless: () => true, headless: async () => null, renderer })
    expect(await none(card(), { kind: 'scroll', dy: 100 })).toBe('unavailable')
  })

  it('a use card (a screen, a phone) is always main’s, even with pages in webviews', async () => {
    const renderer = vi.fn(async () => 'done')
    const page = headlessPage()
    const browse = memberBrowser({ pagesHeadless: () => false, headless: async () => page, renderer })
    expect(await browse(card('screen://main'), { kind: 'click', x: 0.1, y: 0.1 })).toBe('done')
    expect(renderer).not.toHaveBeenCalled()
  })
})

describe('the action, on the card’s webview', () => {
  it('a press lands where it was pressed on the picture, as a left click', () => {
    expect(memberWebviewSteps({ kind: 'click', x: 0.5, y: 0.25 }, { width: 800, height: 600 })).toEqual([
      { kind: 'input', event: { type: 'mouseMove', x: 400, y: 150 } },
      { kind: 'input', event: { type: 'mouseDown', x: 400, y: 150, button: 'left', clickCount: 1 } },
      { kind: 'input', event: { type: 'mouseUp', x: 400, y: 150, button: 'left', clickCount: 1 } }
    ])
  })

  it('an address loads only when it is a plain public page (asked again here)', () => {
    expect(memberWebviewSteps({ kind: 'navigate', url: 'https://www.wikipedia.org/' }, { width: 800, height: 600 })).toEqual([{ kind: 'load', url: 'https://www.wikipedia.org/' }])
    expect(memberWebviewSteps({ kind: 'navigate', url: 'http://localhost:3000/' }, { width: 800, height: 600 })).toBeNull()
  })

  it('typing is inserted text, Enter submits, a scroll is the page scrolled', () => {
    const size = { width: 800, height: 600 }
    expect(memberWebviewSteps({ kind: 'type', text: 'hello' }, size)).toEqual([{ kind: 'insert', text: 'hello' }])
    expect(memberWebviewSteps({ kind: 'key', key: 'Enter' }, size)).toEqual([
      { kind: 'input', event: { type: 'keyDown', keyCode: 'Enter' } },
      { kind: 'input', event: { type: 'char', keyCode: '\r' } },
      { kind: 'input', event: { type: 'keyUp', keyCode: 'Enter' } }
    ])
    expect(memberWebviewSteps({ kind: 'key', key: 'Backspace' }, size)).toEqual([
      { kind: 'input', event: { type: 'keyDown', keyCode: 'Backspace' } },
      { kind: 'input', event: { type: 'keyUp', keyCode: 'Backspace' } }
    ])
    expect(memberWebviewSteps({ kind: 'scroll', dy: -240 }, size)).toEqual([{ kind: 'scroll', dy: -240 }])
  })

  it('runs on a webview with its own methods, never a script built from the member’s words', async () => {
    const calls: string[] = []
    const webview: MemberWebview = {
      clientWidth: 800,
      clientHeight: 600,
      loadURL: async (url) => void calls.push(`load ${url}`),
      sendInputEvent: (event) => void calls.push(`input ${event.type}`),
      insertText: async (text) => void calls.push(`insert ${text}`),
      executeJavaScript: async (code) => void calls.push(`js ${code}`)
    }
    expect(await runMemberWebview(webview, { kind: 'type', text: "'); alert(1); ('" })).toBe('done')
    expect(await runMemberWebview(webview, { kind: 'scroll', dy: 120 })).toBe('done')
    expect(await runMemberWebview(webview, { kind: 'click', x: 1, y: 1 })).toBe('done')
    expect(await runMemberWebview(webview, { kind: 'navigate', url: 'https://example.org/' })).toBe('done')
    expect(await runMemberWebview(webview, { kind: 'navigate', url: 'javascript:alert(1)' })).toBe('bad_address')
    expect(calls).toEqual(["insert '); alert(1); ('", 'js scrollBy(0, 120)', 'input mouseMove', 'input mouseDown', 'input mouseUp', 'load https://example.org/'])
  })

  it('a load the card itself takes over (ERR_ABORTED: the canvas sets the webview’s src as it goes) is done; any other failure is not', async () => {
    const aborted = Object.assign(new Error("Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_ABORTED (-3) loading 'https://example.org/'"), { code: 'ERR_ABORTED', errno: -3 })
    const base = { clientWidth: 800, clientHeight: 600, sendInputEvent: () => undefined, insertText: async () => undefined, executeJavaScript: async () => undefined }
    expect(await runMemberWebview({ ...base, loadURL: async () => Promise.reject(aborted) }, { kind: 'navigate', url: 'https://example.org/' })).toBe('done')
    // As it reaches the renderer over IPC: the code is only in the words.
    expect(await runMemberWebview({ ...base, loadURL: async () => Promise.reject(new Error(aborted.message)) }, { kind: 'navigate', url: 'https://example.org/' })).toBe('done')
    const unreachable = new Error("Error invoking remote method 'GUEST_VIEW_MANAGER_CALL': Error: ERR_NAME_NOT_RESOLVED (-105) loading 'https://nowhere.example/'")
    await expect(runMemberWebview({ ...base, loadURL: async () => Promise.reject(unreachable) }, { kind: 'navigate', url: 'https://nowhere.example/' })).rejects.toThrow(/ERR_NAME_NOT_RESOLVED/)
  })

  it('reads only a whole action: anything else is refused before the webview is touched', async () => {
    const touched = vi.fn()
    const webview = { clientWidth: 800, clientHeight: 600, loadURL: touched, sendInputEvent: touched, insertText: touched, executeJavaScript: touched } as unknown as MemberWebview
    expect(await runMemberWebview(webview, { kind: 'scroll', dy: Number.POSITIVE_INFINITY } as MemberBrowse)).toBe('bad_action')
    expect(await runMemberWebview(webview, { kind: 'evaluate', code: '1' } as unknown as MemberBrowse)).toBe('bad_action')
    expect(touched).not.toHaveBeenCalled()
  })
})
