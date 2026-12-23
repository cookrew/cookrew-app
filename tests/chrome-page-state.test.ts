import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserNodeData } from '../src/shared/model'
import { pageStatePatch } from '../src/main/chrome-page-state'

// Owner 2026-12-23: signed in to Cloudflare in the desktop card's web view, the
// card's Chrome was turned away to /login, the card's address went with it, and
// the web view was taken to the sign-in page.

type Handler = (params: Record<string, unknown>) => void

class FakeCdp {
  static last: FakeCdp | null = null
  location = 'about:blank'
  /** Where the site sends a page that asks for an address. */
  static redirect: (url: string) => string = (url) => url
  navigated: string[] = []
  private handlers = new Map<string, Handler[]>()
  onClose: (() => void) | null = null
  constructor() {
    FakeCdp.last = this
  }
  async connect(): Promise<void> {}
  close(): void {}
  on(event: string, fn: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn])
  }
  off(event: string, fn: Handler): void {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== fn))
  }
  emit(event: string, params: Record<string, unknown>): void {
    for (const fn of this.handlers.get(event) ?? []) fn(params)
  }
  go(url: string): void {
    this.location = url
    this.emit('Page.frameNavigated', { frame: { url } })
  }
  async send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (method === 'Runtime.evaluate' && String(params?.expression ?? '').includes('location.href')) {
      return { result: { value: { url: this.location, title: '' } } }
    }
    if (method === 'Page.navigate') {
      this.navigated.push(String(params?.url))
      this.location = FakeCdp.redirect(String(params?.url))
    }
    return {}
  }
}

vi.mock('../src/main/cdp-client', () => ({ CdpClient: FakeCdp }))

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))
const HOME = 'https://dash.test/home'
const DOMAINS = 'https://dash.test/domains'
const LOGIN = 'https://dash.test/login?redirect_uri=x'

/** A card, its Chrome at HOME, and the rule between them as index.ts wires it. */
async function rig(viewLoaded: boolean) {
  const { HeadlessInstance } = await import('../src/main/headless-chrome')
  const tab = { id: 't', url: HOME, title: '' }
  const at = { viewLoaded }
  let card = { kind: 'browser', id: 'c', name: 'c', url: HOME, tabs: [tab], activeTabId: 't', position: { x: 0, y: 0 }, size: { width: 720, height: 560 } } as BrowserNodeData
  const instance = new HeadlessInstance({ executablePath: '/none', profileDir: '/none', width: 720, height: 560, tabs: [tab], activeTabId: 't' })
  instance.onPageState = (tabId, state) => {
    const patch = pageStatePatch(card, tabId, state, at.viewLoaded)
    if (patch === 'left') return false
    if (patch !== 'same') card = { ...card, ...patch }
    return true
  }
  const target = { id: 'target', type: 'page', url: HOME, webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' }
  await (instance as unknown as { connectPage(t: unknown, g: unknown): Promise<unknown> }).connectPage(tab, target)
  const cdp = FakeCdp.last as FakeCdp
  cdp.go(HOME)
  await settle()
  const send = async (url: string): Promise<void> => {
    card = { ...card, url, tabs: [{ ...tab, url }] }
    await instance.syncTabs(card.tabs!, 't')
    await settle()
  }
  return { instance, cdp, at, send, card: () => card }
}

describe("a card's address and its Chrome's", () => {
  afterEach(() => {
    FakeCdp.redirect = (url) => url
    vi.useRealTimers()
  })

  it('a Chrome sent after the web view and turned away to the sign-in page does not move the card', async () => {
    const r = await rig(true)
    FakeCdp.redirect = () => LOGIN
    await r.send(DOMAINS)
    expect(r.cdp.location).toBe(LOGIN)
    expect(r.card().url).toBe(DOMAINS)
    expect(r.instance.strayed()).toBe(true)
  })

  it('nor does one that leaves by itself later, with no step of the card', async () => {
    const r = await rig(true)
    r.cdp.go(LOGIN)
    await settle()
    expect(r.card().url).toBe(HOME)
  })

  it('is not sent to the same address again at every command, and goes to the next one', async () => {
    const r = await rig(true)
    FakeCdp.redirect = () => LOGIN
    await r.send(DOMAINS)
    await r.instance.syncTabs(r.card().tabs!, 't')
    await r.instance.syncTabs(r.card().tabs!, 't')
    expect(r.cdp.navigated).toEqual([DOMAINS])
    FakeCdp.redirect = (url) => url
    await r.send(HOME)
    expect(r.cdp.navigated).toEqual([DOMAINS, HOME])
    expect(r.instance.strayed()).toBe(false)
  })

  it("an agent's own navigate that is turned away leaves the card at the address it asked for", async () => {
    const r = await rig(true)
    FakeCdp.redirect = () => LOGIN
    const going = r.instance.navigate(DOMAINS)
    await settle()
    r.cdp.emit('Page.loadEventFired', {})
    await going
    expect(r.card().url).toBe(DOMAINS)
  })

  it('what someone does in Chrome still moves the card, a page that had strayed at once', async () => {
    const r = await rig(true)
    r.instance.acted()
    r.cdp.go(DOMAINS)
    await settle()
    expect(r.card().url).toBe(DOMAINS)
    const s = await rig(true)
    s.cdp.go(LOGIN)
    await settle()
    expect(s.card().url).toBe(HOME)
    await s.instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
    expect(s.card().url).toBe(HOME)
    await s.instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1 })
    expect(s.card().url).toBe(LOGIN)
  })

  it('with no web view of the card, its Chrome is the card, redirects and all', async () => {
    const r = await rig(false)
    FakeCdp.redirect = () => LOGIN
    await r.send(DOMAINS)
    expect(r.card().url).toBe(LOGIN)
  })

  it('a Chrome that strayed under the web view does not take the card once the view closes', async () => {
    const r = await rig(true)
    r.cdp.go(LOGIN)
    await settle()
    r.at.viewLoaded = false
    r.cdp.go(LOGIN + '&again=1')
    await settle()
    expect(r.card().url).toBe(HOME)
  })
})
