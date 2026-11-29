import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevicePairing } from '../src/renderer/src/account/DevicePairing'
import { NewSheet, type NewSource } from '../src/renderer/src/new-thing/NewSheet'
import { deviceSources } from '../src/renderer/src/new-thing/device-sources'
import { createSandboxPanel, pendingSandboxes, type SandboxTransport } from '../src/renderer/src/new-thing/sandbox-panel'
import { PendingSandboxTile } from '../src/renderer/src/new-thing/DeviceTiles'
import { newAtStop } from '../src/renderer/src/zoom/zoom-path'
import type { SandboxOrder } from '../src/shared/cloud'
import { SANDBOX_ORDER_WORDS as COPY } from '../src/shared/cloud-words'

const noop = (): void => undefined
const queued: SandboxOrder = {
  id: 'AAAAAAAAAAAAAAAAAAAAAA', user: 'test', provider: { account: 'cookrew-cloud', deviceId: 'host' }, name: 'Cloud sandbox', firstTask: null,
  state: 'queued', deviceId: null, error: null, createdAt: 0, endsAt: 86_400_000
}
const host = { account: 'cookrew-cloud', name: 'Solis', deviceId: 'host', official: true, online: true, sandboxes: { free: 2, capacity: 4, lifetimeMs: 86_400_000 }, models: null }
const ok = <T,>(value: T) => ({ ok: true as const, value })

afterEach(() => vi.useRealTimers())

it('uses the same entry at the matching stop on each zoom side', () => {
  for (const dir of ['agents', 'items'] as const) {
    expect(newAtStop(dir, -2, false)).toBe('device')
    expect(newAtStop(dir, -1, false)).toBe('workspace')
    expect(newAtStop(dir, -1.5, false)).toBeNull()
    expect(newAtStop(dir, -2, true)).toBeNull()
  }
})

it('shows a single New Device button in the desktop account row', () => {
  const html = renderToStaticMarkup(<DevicePairing disabled={false} />)
  expect(html).toMatch(/<button[^>]*>.*NEW DEVICE<\/button>/)
  expect(html).not.toContain('PAIR A PHONE')
})

it('offers desktop pairing and console instructions with a cloud option on both', () => {
  const consoleSources = deviceSources({ surface: 'console', username: 'test', watch: false }, host)
  const desktopSources = deviceSources({ surface: 'desktop', username: 'test', watch: true }, host)
  expect(consoleSources.map((source) => source.id)).toEqual(['cloud', 'computer', 'phone'])
  expect(desktopSources.map((source) => source.id)).toEqual(['cloud', 'computer', 'phone', 'watch'])
  expect(consoleSources[1].consequence).toContain('@test')
  expect(consoleSources[2].consequence).toContain('console.cookrew.dev')
  expect(desktopSources.map((source) => source.primary)).toEqual(['START CLOUD SANDBOX', 'SHOW A JOIN CODE', 'PAIR THIS PHONE', 'PAIR THIS WATCH'])
  expect(consoleSources[0].meta).toContain('2 of 4 free')
})

it('renders the selected source, its consequence and the disabled primary with a sentence', () => {
  const sources: NewSource[] = deviceSources({ surface: 'desktop', username: 'test', watch: false }, { ...host, sandboxes: { ...host.sandboxes, free: 0 } })
  const render = (selected: string): string => renderToStaticMarkup(<NewSheet title="New device" sources={sources} selected={selected} onSelect={noop} onCancel={noop} onPrimary={noop} />)
  const cloud = render('cloud')
  expect(cloud).toMatch(/aria-pressed="true"[^>]*>.*Cloud sandbox/)
  expect(cloud).toContain('server can read what runs in it')
  expect(cloud).toContain(COPY.full)
  expect(cloud).toMatch(/<button[^>]*disabled[^>]*>START CLOUD SANDBOX/)
  expect(render('computer')).toMatch(/<button[^>]*>SHOW A JOIN CODE/)
})

describe('cloud sandbox order progress', () => {
  it('orders, refreshes every three seconds while moving and stops when ready', async () => {
    vi.useFakeTimers()
    const joined = { ...queued, state: 'joined' as const, deviceId: 'vm' }
    const orders = vi.fn<SandboxTransport['orders']>()
      .mockResolvedValueOnce(ok([]))
      .mockResolvedValueOnce(ok([{ ...queued, state: 'starting' }]))
      .mockResolvedValueOnce(ok([joined]))
      .mockResolvedValueOnce(ok([{ ...joined, state: 'ready' }]))
    const order = vi.fn().mockResolvedValue(ok(queued))
    const panel = createSandboxPanel({ orders, order, providers: async () => ok([host]), end: async () => ok(null) })
    const stop = panel.watch()
    await panel.loadProviders()
    expect(panel.get().providers).toEqual([host])
    expect(await panel.order('host', '  Run tests  ')).toBe(true)
    expect(order).toHaveBeenCalledWith({ provider: 'host', firstTask: 'Run tests' })
    expect(pendingSandboxes(panel.get(), []).map((item) => item.state)).toEqual(['queued'])
    await vi.advanceTimersByTimeAsync(3000)
    expect(pendingSandboxes(panel.get(), []).map((item) => item.state)).toEqual(['starting'])
    await vi.advanceTimersByTimeAsync(3000)
    expect(pendingSandboxes(panel.get(), []).map((item) => item.state)).toEqual(['joined'])
    expect(pendingSandboxes(panel.get(), ['vm'])).toEqual([])
    await vi.advanceTimersByTimeAsync(9000)
    expect(orders).toHaveBeenCalledTimes(4)
    stop()
  })

  it('shows a failure as text, lets it be dismissed, and reports order refusals', async () => {
    const order = { ...queued, state: 'failed' as const, error: '\u0000<img src=x>' }
    const panel = createSandboxPanel({ orders: async () => ok([order]), providers: async () => ok([]), order: async () => ({ ok: false, why: COPY.limit }), end: async () => ok(null) })
    await panel.refresh()
    const html = renderToStaticMarkup(<PendingSandboxTile order={order} onRemove={noop} onDismiss={noop} />)
    expect(html).toContain('Failed')
    expect(html).toContain('&lt;img src=x&gt;')
    expect(html).not.toContain('<img')
    expect(html).toContain('Dismiss')
    panel.dismiss(order.id)
    expect(pendingSandboxes(panel.get(), [])).toEqual([])
    expect(await panel.order('host', '')).toBe(false)
    expect(panel.get().problem).toBe(COPY.limit)
  })
})

it('draws every card with the app’s own icons and says what each choice does', () => {
  const html = renderToStaticMarkup(<NewSheet title="New device" sources={deviceSources({ surface: 'console', username: 'test', watch: false }, host)} selected="cloud" onSelect={noop} onCancel={noop} onPrimary={noop} />)
  expect(html).not.toContain('☁')
  expect(html.match(/class="cr-icon/g)?.length).toBe(3)
  expect(html).toContain('Sign in on it, or a code from a desktop')
  expect(html).toContain('Sign in on the phone')
})
