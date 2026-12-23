import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserNodeData, TerminalNodeData } from '../src/shared/model'
import type { UseSignal } from '../src/shared/use-signal'
import { WorkspaceStore } from '../src/main/store'
import { HeadlessBrowserCommandEngine } from '../src/main/headless-browser-command'
import type { HeadlessBrowserManager } from '../src/main/headless-browser-manager'
import type { HeadlessInstance } from '../src/main/headless-chrome'
import { NATIVE_HELD_TTL_MS, NativePages, type NativeRunRequest } from '../src/main/native-page-driver'

// Owner 12-07 (option A, step 2; engine: "Desktop web view"): while the
// desktop holds a card in its own web view, the agent's hand is there, and the
// card's Chrome is left alone, so nothing is ever done twice.

function rig(now = { t: 1_000 }) {
  const sent: NativeRunRequest[] = []
  let n = 0
  const pages = new NativePages({ send: (r) => void sent.push(r), now: () => now.t, timeoutMs: 50, newId: () => `r${++n}` })
  return { pages, sent, now }
}

describe('NativePages', () => {
  it('believes a hold only while the desktop keeps saying it', () => {
    const { pages, now } = rig()
    expect(pages.hold([{ card: 'c1', url: 'https://a/' }, { card: 'c2', url: 'https://b/' }])).toBe(true)
    expect(pages.isHeld('c1', 'https://a/')).toBe(true)
    expect(pages.hold([{ card: 'c2', url: 'https://b/' }])).toBe(true)
    expect(pages.isHeld('c1', 'https://a/')).toBe(false)
    now.t += NATIVE_HELD_TTL_MS + 1
    expect(pages.isHeld('c2', 'https://b/')).toBe(false)
    expect(pages.driverFor('c2', 'https://b/')).toBeNull()
  })

  it("holds a card only on the address its view is on: once the card's Chrome went elsewhere, the Chrome acts", () => {
    const { pages } = rig()
    pages.hold([{ card: 'c1', url: 'https://a/' }])
    expect(pages.driverFor('c1', 'https://a/')).not.toBeNull()
    expect(pages.driverFor('c1', 'https://a/next')).toBeNull()
  })

  it('a view out of sight leaves the steps to Chrome, unless the sign-in is in the view only', () => {
    const { pages } = rig()
    const url = 'https://dash.a.test/home'
    pages.hold([{ card: 'c1', url, unseen: true }])
    expect(pages.isLoaded('c1')).toBe(true)
    expect(pages.driverFor('c1', url)).toBeNull()
    pages.stayInView('c1', 'https://www.a.test/', true)
    expect(pages.driverFor('c1', url)?.navigate).toBeDefined()
    // The card was sent on in its Chrome while nobody saw the view: the view is still where the sign-in is.
    expect(pages.driverFor('c1', 'https://dash.a.test/domains')).not.toBeNull()
    // Another site on the same card is another sign-in.
    pages.hold([{ card: 'c1', url: 'https://b.test/', unseen: true }])
    expect(pages.driverFor('c1', 'https://b.test/')).toBeNull()
    expect(pages.driverFor('c1', url)).toBeNull()
    pages.hold([{ card: 'c1', url, unseen: true }])
    pages.stayInView('c1', url, false)
    expect(pages.driverFor('c1', url)).toBeNull()
  })

  it('waits for the view that is on its way to the new address, and not for one out of sight', async () => {
    const { pages } = rig()
    pages.hold([{ card: 'c1', url: 'https://a/' }])
    setTimeout(() => pages.hold([{ card: 'c1', url: 'https://a/next' }]), 60)
    expect(await pages.settledDriver('c1', () => 'https://a/next')).not.toBeNull()
    expect(await pages.settledDriver('c1', () => 'https://a/other', 60)).toBeNull()
    pages.hold([{ card: 'c1', url: 'https://a/', unseen: true }])
    const began = Date.now()
    expect(await pages.settledDriver('c1', () => 'https://a/next')).toBeNull()
    expect(Date.now() - began).toBeLessThan(40)
  })

  it('refuses a hold that is not a short list of card ids', () => {
    const { pages } = rig()
    expect(pages.hold('c1')).toBe(false)
    expect(pages.hold(['c1'])).toBe(false)
    expect(pages.hold([{ card: 'c1' }])).toBe(false)
    expect(pages.hold(Array.from({ length: 65 }, (_, i) => ({ card: `c${i}`, url: 'https://a/' })))).toBe(false)
  })

  it('runs in the app and resolves with its answer', async () => {
    const { pages, sent } = rig()
    pages.hold([{ card: 'c1', url: 'https://a/' }])
    const value = pages.driverFor('c1', 'https://a/')!.evaluate('document.title')
    expect(sent).toEqual([{ id: 'r1', card: 'c1', op: 'eval', expr: 'document.title' }])
    expect(pages.answer({ id: 'r1', ok: true, value: 'TODO' })).toBe(true)
    await expect(value).resolves.toBe('TODO')
    expect(pages.answer({ id: 'r1', ok: true, value: 'again' })).toBe(false)
  })

  it("says the app's error, and gives up when the app never answers", async () => {
    const { pages } = rig()
    pages.hold([{ card: 'c1', url: 'https://a/' }])
    const failed = pages.driverFor('c1', 'https://a/')!.evaluate('x')
    pages.answer({ id: 'r1', ok: false, error: 'ReferenceError: x' })
    await expect(failed).rejects.toThrow(/web view: ReferenceError: x/)
    await expect(pages.driverFor('c1', 'https://a/')!.evaluate('y')).rejects.toThrow(/did not answer/)
  })

  it('a view loaded but not on screen says so, so the page clicks instead', async () => {
    const { pages } = rig()
    pages.hold([{ card: 'c1', url: 'https://a/' }])
    const click = pages.driverFor('c1', 'https://a/')!.clickAt(10, 20)
    pages.answer({ id: 'r1', ok: true, value: 'unplaced' })
    await expect(click).rejects.toMatchObject({ name: 'Error', message: /not on screen/ })
  })
})

describe('the command engine with a card the desktop holds', () => {
  const terminal: TerminalNodeData = {
    kind: 'terminal', id: 'agent-1', name: 'Agent', preset: 'Codex', command: 'codex', cwd: '/tmp', orch: true, role: null,
    position: { x: 0, y: 0 }, size: { width: 640, height: 420 }
  }
  const card: BrowserNodeData = {
    kind: 'browser', id: 'browser-1', name: 'Shared', url: 'https://example.test',
    tabs: [{ id: 'tab-1', url: 'https://example.test', title: '' }], activeTabId: 'tab-1',
    position: { x: 700, y: 0 }, size: { width: 720, height: 560 }
  }
  let store: WorkspaceStore
  let chrome: HeadlessInstance
  let manager: HeadlessBrowserManager
  let pages: NativePages
  let sent: NativeRunRequest[]
  let signals: UseSignal[]
  let previewVisible: boolean
  let showPreview: ReturnType<typeof vi.fn>
  let shots: string
  let engine: HeadlessBrowserCommandEngine
  // The app's side: every run answered at once, as the desktop would.
  let app: (r: NativeRunRequest) => { ok: boolean; value?: unknown; error?: string }

  beforeEach(() => {
    store = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-native-drive-')), 'data'))
    store.addNode(terminal)
    store.addNode(card)
    chrome = {
      evaluate: vi.fn(() => Promise.resolve('from-chrome')),
      clickAt: vi.fn(() => Promise.resolve()),
      navigate: vi.fn(() => Promise.resolve()),
      beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn())),
      pageInfo: vi.fn(() => Promise.resolve({ url: 'https://example.test', title: '', viewport: '720x560' }))
    } as unknown as HeadlessInstance
    manager = { syncNode: vi.fn(() => Promise.resolve(chrome)) } as unknown as HeadlessBrowserManager
    sent = []
    signals = []
    previewVisible = false
    showPreview = vi.fn()
    shots = mkdtempSync(path.join(tmpdir(), 'cookrew-native-shots-'))
    app = (r) => {
      if (r.op === 'click') return { ok: true, value: 'trusted' }
      if (r.op === 'capture') return { ok: true, value: { jpeg: Buffer.from('jpeg-bytes').toString('base64'), w: 700, h: 500 } }
      if (r.op === 'preview') return { ok: true, value: 'native-jpeg' }
      if (r.expr.includes('el.click()')) return { ok: true, value: 'Clicked' }
      if (r.expr.includes('getBoundingClientRect')) return { ok: true, value: { x: 50, y: 60, w: 700, h: 500, inView: true } }
      return { ok: true, value: 'from-web-view' }
    }
    pages = new NativePages({
      send: (r) => {
        sent.push(r)
        queueMicrotask(() => pages.answer({ id: r.id, ...app(r) }))
      },
      timeoutMs: 200
    })
    engine = new HeadlessBrowserCommandEngine({
      store,
      manager,
      addNode: (node) => store.addNode(node),
      updateNode: (id, patch) => store.updateNode(id, patch),
      connectNodes: (a, b) => void store.connectAcross(a, b),
      onUse: (s) => void signals.push(s),
      preview: { visible: () => previewVisible, send: showPreview },
      shotsDir: shots,
      nativePage: (id, url) => pages.driverFor(id, url)
    })
  })

  afterEach(() => vi.restoreAllMocks())

  it('clicks in the web view with a trusted press, and never touches the Chrome', async () => {
    pages.hold([{ card: card.id, url: card.url }])
    await expect(engine.run(['click', 'Shared', '@e3'], terminal.id)).resolves.toBe('Clicked')
    expect(sent.some((r) => r.op === 'click' && r.x === 50 && r.y === 60)).toBe(true)
    expect(manager.syncNode).not.toHaveBeenCalled()
    expect(chrome.clickAt).not.toHaveBeenCalled()
    expect(chrome.evaluate).not.toHaveBeenCalled()
    // The cursor is where the web view has the element.
    expect(signals.find((s) => s.verb === 'click')).toMatchObject({ card: card.id, agent: terminal.id })
  })

  it('previews the web view after a click and after a read without a cursor point', async () => {
    previewVisible = true
    pages.hold([{ card: card.id, url: card.url }])
    await engine.run(['click', 'Shared', '@e3'], terminal.id)
    // A click's picture waits for the page to answer it.
    await vi.waitFor(() => expect(showPreview).toHaveBeenCalledWith({ card: card.id, at: signals.at(-1)?.at, jpeg: 'native-jpeg' }))
    await engine.run(['text', 'Shared'], terminal.id)
    await vi.waitFor(() => expect(showPreview).toHaveBeenLastCalledWith({ card: card.id, at: signals.at(-1)?.at, jpeg: 'native-jpeg' }))
    expect(sent.filter((r) => r.op === 'preview')).toHaveLength(2)
    expect(manager.syncNode).not.toHaveBeenCalled()
  })

  it('reads, fills and evaluates in the web view', async () => {
    pages.hold([{ card: card.id, url: card.url }])
    await expect(engine.run(['evaluate', 'Shared', 'document.title'], terminal.id)).resolves.toBe('from-web-view')
    await expect(engine.run(['text', 'Shared'], terminal.id)).resolves.toBe('from-web-view')
    await engine.run(['fill', 'Shared', '#q', 'hello'], terminal.id)
    expect(sent.filter((r) => r.op === 'eval').some((r) => r.op === 'eval' && r.expr.includes('"hello"'))).toBe(true)
    expect(chrome.evaluate).not.toHaveBeenCalled()
  })

  it('clicks through the page when the web view is loaded but not on screen', async () => {
    pages.hold([{ card: card.id, url: card.url }])
    const answer = app
    app = (r) => (r.op === 'click' ? { ok: true, value: 'unplaced' } : answer(r))
    await expect(engine.run(['click', 'Shared', '@e3'], terminal.id)).resolves.toBe('Clicked')
    const last = sent[sent.length - 1]
    expect(last.op === 'eval' && last.expr.includes('el.click()')).toBe(true)
    expect(chrome.clickAt).not.toHaveBeenCalled()
  })

  it("saves what the web view shows as the card's screenshot", async () => {
    pages.hold([{ card: card.id, url: card.url }])
    const out = await engine.run(['screenshot', 'Shared', 'look.jpg'], terminal.id)
    expect(out).toContain(path.join(shots, 'look.jpg'))
    expect(out).toContain('700x500')
    expect(readFileSync(path.join(shots, 'look.jpg'), 'utf8')).toBe('jpeg-bytes')
  })

  it('navigates in the Chrome: the web view follows the card', async () => {
    pages.hold([{ card: card.id, url: card.url }])
    await engine.run(['navigate', 'Shared', 'https://example.test/next'], terminal.id)
    expect(chrome.navigate).toHaveBeenCalledWith('https://example.test/next')
    expect(sent).toHaveLength(0)
  })

  it('navigates in the web view itself while the sign-in is only there', async () => {
    const url = 'http://127.0.0.1:9/home'
    store.updateNode(card.id, { url, tabs: [{ id: 't', url, title: '' }], activeTabId: 't' } as Partial<BrowserNodeData>)
    pages.hold([{ card: card.id, url, unseen: true }])
    pages.stayInView(card.id, url, true)
    app = () => ({ ok: true, value: true })
    await expect(engine.run(['navigate', 'Shared', 'http://127.0.0.1:9/next'], terminal.id)).resolves.toBe('Navigated to http://127.0.0.1:9/next')
    expect(sent.some((r) => r.op === 'eval' && r.expr.includes('location.assign("http://127.0.0.1:9/next")'))).toBe(true)
    expect(chrome.navigate).not.toHaveBeenCalled()
  })

  it('acts in the Chrome while the web view is still on an address the card has left', async () => {
    pages.hold([{ card: card.id, url: 'https://example.test/old' }])
    await expect(engine.run(['evaluate', 'Shared', 'document.title'], terminal.id)).resolves.toBe('from-chrome')
    expect(sent).toHaveLength(0)
  })

  it('acts in the Chrome as before once the desktop no longer holds the card', async () => {
    await expect(engine.run(['evaluate', 'Shared', 'document.title'], terminal.id)).resolves.toBe('from-chrome')
    expect(sent).toHaveLength(0)
  })
})
