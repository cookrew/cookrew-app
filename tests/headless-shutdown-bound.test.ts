// QUIT NEVER WAITS FOREVER ON A DEVICE (2026-11-29, live: 0.6.67 sat half shut
// down for minutes and had to be killed). The app's quit awaits
// browserManager.shutdown(), which stops every card's instance — Chromes, and
// devices too — and waits for any still starting. One stop or start that never
// settles held the quit with no end. The whole shutdown is now bounded; a card
// that did not finish is named in the log and the quit goes on.
import { describe, expect, it, vi } from 'vitest'
import type { BrowserNodeData } from '../src/shared/model'
import { HeadlessBrowserManager, type HeadlessBrowserManagerDeps } from '../src/main/headless-browser-manager'
import type { HeadlessInstance, HeadlessOptions } from '../src/main/headless-chrome'

const card = (id: string): BrowserNodeData => ({
  kind: 'browser',
  id,
  name: id,
  url: 'https://example.test/',
  tabs: [{ id: `${id}-tab`, url: 'https://example.test/', title: '' }],
  activeTabId: `${id}-tab`,
  position: { x: 0, y: 0 },
  size: { width: 720, height: 560 }
})

const never = <T>(): Promise<T> => new Promise<T>(() => undefined)

function instance(over: { start?: () => Promise<void>; stop?: () => Promise<unknown> } = {}) {
  const stop = vi.fn(over.stop ?? (async () => ({ pid: 1, forced: false })))
  const made = {
    start: vi.fn(over.start ?? (async () => {})),
    stop,
    syncTabs: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
    onExit: () => undefined,
    onPageState: () => undefined,
    onTabClosed: () => undefined
  } as unknown as HeadlessInstance
  return { made, stop }
}

function manager(make: (o: HeadlessOptions) => HeadlessInstance, over: Partial<HeadlessBrowserManagerDeps> = {}) {
  const nodes = new Map(['fine', 'stuck'].map((id) => [id, card(id)]))
  return new HeadlessBrowserManager({
    enabled: () => true,
    chromePath: () => '/fake/chrome',
    profileRoot: () => '/profiles',
    resolveNode: (id) => nodes.get(id) ?? null,
    onPageState: vi.fn(),
    onTabOpened: vi.fn(),
    onTabClosed: vi.fn(),
    makeInstance: make,
    ...over
  })
}

describe('a quit is never held by a device that does not settle', () => {
  it('a stop that never returns: shutdown ends at the bound, the other card still stopped, the stuck one named', async () => {
    vi.useFakeTimers()
    try {
      const fine = instance()
      const stuck = instance({ stop: never })
      const queue = [fine, stuck]
      const lines: string[] = []
      const m = manager(() => queue.shift()!.made, { shutdownBoundMs: 5000, log: (line) => lines.push(line) })
      await m.syncNode(card('fine'))
      await m.syncNode(card('stuck'))
      let done = false
      const shut = m.shutdown().then(() => (done = true))
      await vi.advanceTimersByTimeAsync(4999)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await shut
      expect(fine.stop).toHaveBeenCalled()
      expect(stuck.stop).toHaveBeenCalled()
      expect(lines.join('\n')).toMatch(/stuck/)
      expect(lines.join('\n')).not.toMatch(/\bfine\b/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a start that never finishes does not hold the quit either', async () => {
    vi.useFakeTimers()
    try {
      const starting = instance({ start: never })
      const lines: string[] = []
      const m = manager(() => starting.made, { shutdownBoundMs: 5000, log: (line) => lines.push(line) })
      void m.syncNode(card('stuck'))
      await vi.advanceTimersByTimeAsync(0)
      let done = false
      const shut = m.shutdown().then(() => (done = true))
      await vi.advanceTimersByTimeAsync(5000)
      await shut
      expect(done).toBe(true)
      expect(starting.stop).toHaveBeenCalled()
      expect(lines.join('\n')).toMatch(/stuck/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a shutdown where everything settles ends at once and logs nothing', async () => {
    const lines: string[] = []
    const m = manager(() => instance().made, { shutdownBoundMs: 5000, log: (line) => lines.push(line) })
    await m.syncNode(card('fine'))
    await expect(m.shutdown()).resolves.toBeUndefined()
    expect(lines).toEqual([])
  })

  it('a second call returns the same bounded shutdown', async () => {
    const m = manager(() => instance().made, { shutdownBoundMs: 5000 })
    await m.syncNode(card('fine'))
    expect(m.shutdown()).toBe(m.shutdown())
  })
})
