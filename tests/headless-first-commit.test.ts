import { afterEach, describe, expect, it, vi } from 'vitest'

// D-P2-2: on a cold start Chrome lists the card's page target with the card's
// address while the document is still the initial about:blank. connectPage read
// location.href at once and wrote about:blank back to the card, so after a
// restart every browser card's address was blank (Electron 0.6.111 too).
// Nothing Chrome says before the first navigation commits may overwrite the
// card's address with about:blank.

type Handler = (params: Record<string, unknown>) => void

class FakeCdp {
  static last: FakeCdp | null = null
  location = 'about:blank'
  title = ''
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
  async send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (method === 'Runtime.evaluate' && String(params?.expression ?? '').includes('location.href')) {
      return { result: { value: { url: this.location, title: this.title } } }
    }
    if (method === 'Page.navigate') {
      this.location = String(params?.url ?? '')
      return {}
    }
    return {}
  }
}

vi.mock('../src/main/cdp-client', () => ({ CdpClient: FakeCdp }))

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function coldPage(cardUrl: string): Promise<{ states: Array<{ url: string; title: string }>; cdp: FakeCdp; instance: unknown }> {
  const { HeadlessInstance } = await import('../src/main/headless-chrome')
  const tab = { id: 'tab-1', url: cardUrl, title: '' }
  const instance = new HeadlessInstance({
    executablePath: '/nonexistent/chrome',
    profileDir: '/nonexistent/profile',
    width: 720,
    height: 560,
    tabs: [tab],
    activeTabId: tab.id
  })
  const states: Array<{ url: string; title: string }> = []
  instance.onPageState = (_tabId, state) => void states.push({ ...state })
  // Chrome's /json at launch: the target already names the card's address,
  // the document is still the initial about:blank.
  const target = { id: 'target-1', type: 'page', url: cardUrl, webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/target-1' }
  await (instance as unknown as { connectPage(tab: unknown, target: unknown): Promise<unknown> }).connectPage(tab, target)
  await settle()
  return { states, cdp: FakeCdp.last as FakeCdp, instance }
}

describe('a browser card on a cold start (D-P2-2)', () => {
  afterEach(() => {
    FakeCdp.last = null
  })

  it('does not write the initial about:blank back to the card before the first navigation commits', async () => {
    const { states, cdp } = await coldPage('https://example.test/app')
    expect(states.map((s) => s.url)).not.toContain('about:blank')
    // Chrome's own target-info change before the commit is the same lie.
    ;(cdp as FakeCdp).emit('Page.loadEventFired', {})
    await settle()
    expect(states.map((s) => s.url)).not.toContain('about:blank')

    // The commit: from now on the page's own address is the truth.
    cdp.location = 'https://example.test/app'
    cdp.title = 'App'
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://example.test/app' } })
    await settle()
    expect(states.at(-1)).toEqual({ url: 'https://example.test/app', title: 'App' })
    expect(states.map((s) => s.url)).not.toContain('about:blank')
  })

  it('reports about:blank once the page really goes there after its first commit', async () => {
    const { states, cdp } = await coldPage('https://example.test/app')
    cdp.location = 'https://example.test/app'
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://example.test/app' } })
    await settle()
    cdp.location = 'about:blank'
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'about:blank' } })
    await settle()
    expect(states.at(-1)?.url).toBe('about:blank')
  })

  it('ignores the pre-commit about:blank from Target.targetInfoChanged as well', async () => {
    const { states, instance } = await coldPage('https://example.test/app')
    ;(instance as { onTargetInfoChanged(p: Record<string, unknown>): void }).onTargetInfoChanged({
      targetInfo: { targetId: 'target-1', url: 'about:blank', title: '' }
    })
    expect(states.map((s) => s.url)).not.toContain('about:blank')
  })

  it('leaves a card that is meant to be blank alone', async () => {
    const { states, cdp } = await coldPage('about:blank')
    cdp.location = 'https://example.test/typed'
    cdp.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://example.test/typed' } })
    await settle()
    expect(states.at(-1)?.url).toBe('https://example.test/typed')
  })
})
