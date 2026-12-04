import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserViewportCoordinator } from '../src/main/browser-viewport'
import { createBrowserCastIpc, type CastPort } from '../src/main/browser-cast-ipc'
import { CastViewer, type ViewerSink } from '../src/main/cast-viewer'
import { budgetScale, capViewportScale, LOCAL_VIEWPORT_PIXEL_BUDGET } from '../src/shared/cast-viewport'
import type { BrowserInstance } from '../src/main/browser-instance'

/**
 * THE DESKTOP'S PAGE AT THE DISPLAY'S OWN SCALE (desktop native page, 12-04).
 *
 * The Mac's window asks for its screen's scale (2 on a Retina display), so the
 * page it shows is Chrome's own 2x rendering drawn pixel for pixel, not a 1x
 * picture stretched (measured: 21.7 dB against Chrome's own rendering, 11% of
 * pixels visibly off; at 2x 29 dB, 3%). The viewport is ONE per page and every
 * viewer gets its frames, so the Mac's scale holds only while the Mac is the
 * page's only viewer: the moment a phone (or anyone) attaches, the page goes
 * back to what it was before this change, before that viewer gets a frame. What
 * the phone receives (owner ruling 11-30, the 0.6.97 path) does not change.
 */

const mac = { width: 1100, height: 720, mobile: false, scale: 2 }
const phone = { width: 390, height: 700, mobile: true }

describe('the coordinator: a scale that is the sole viewer’s own', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
  })
  afterEach(() => vi.useRealTimers())

  it('applies the Mac’s scale while it is the only viewer', async () => {
    const apply = vi.fn(() => Promise.resolve())
    const coordinator = new BrowserViewportCoordinator({ width: 720, height: 560, mobile: false }, apply)
    coordinator.registerViewer('mac')
    coordinator.offer('mac', mac, { solo: true })
    await vi.advanceTimersByTimeAsync(250)
    expect(apply).toHaveBeenLastCalledWith(mac)
    expect(coordinator.state).toMatchObject({ ownerId: 'mac', scale: 2, transitioning: false })
  })

  it('goes back to 1x the moment another viewer attaches, so it never gets a 2x frame', async () => {
    const apply = vi.fn(() => Promise.resolve())
    const coordinator = new BrowserViewportCoordinator({ width: 720, height: 560, mobile: false }, apply)
    coordinator.registerViewer('mac')
    coordinator.offer('mac', mac, { solo: true })
    await vi.advanceTimersByTimeAsync(250)

    coordinator.registerViewer('phone')
    // At once: frames stop (transitioning) before the new viewer listens for any.
    expect(coordinator.state).toMatchObject({ transitioning: true, viewerCount: 2 })
    await vi.advanceTimersByTimeAsync(600)
    expect(apply).toHaveBeenLastCalledWith({ width: 1100, height: 720, mobile: false })
    expect(coordinator.state).toMatchObject({ ownerId: 'mac', transitioning: false })
    expect(coordinator.state.scale ?? 1).toBe(1)
  })

  it('a watcher’s own offer does not bring the Mac’s scale back', async () => {
    const apply = vi.fn(() => Promise.resolve())
    const coordinator = new BrowserViewportCoordinator({ width: 720, height: 560, mobile: false }, apply)
    coordinator.registerViewer('mac')
    coordinator.offer('mac', mac, { solo: true })
    coordinator.registerViewer('phone')
    coordinator.offer('phone', phone)
    coordinator.offer('mac', mac, { solo: true })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(coordinator.state.scale ?? 1).toBe(1)
    expect(apply).not.toHaveBeenCalledWith(mac)
  })

  it('takes the scale again once the other viewer has gone', async () => {
    const apply = vi.fn(() => Promise.resolve())
    const coordinator = new BrowserViewportCoordinator({ width: 720, height: 560, mobile: false }, apply)
    coordinator.registerViewer('mac')
    coordinator.offer('mac', mac, { solo: true })
    coordinator.registerViewer('phone')
    await vi.advanceTimersByTimeAsync(1_000)
    coordinator.unregisterViewer('phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(apply).toHaveBeenLastCalledWith(mac)
    expect(coordinator.state.scale).toBe(2)
  })

  it('leaves a scale that is not solo as it was: a phone that owns the page keeps its 3x beside a watcher', async () => {
    const apply = vi.fn(() => Promise.resolve())
    const coordinator = new BrowserViewportCoordinator({ width: 720, height: 560, mobile: false }, apply)
    const phone3x = { ...phone, scale: 3 }
    coordinator.registerViewer('phone')
    coordinator.offer('phone', phone3x)
    await vi.advanceTimersByTimeAsync(250)
    coordinator.registerViewer('mac')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(coordinator.state).toMatchObject({ ownerId: 'phone', scale: 3, transitioning: false })
  })

  it('holds no scale back through an agent’s command', async () => {
    const apply = vi.fn(() => Promise.resolve())
    const coordinator = new BrowserViewportCoordinator({ width: 720, height: 560, mobile: false }, apply)
    coordinator.registerViewer('mac')
    coordinator.offer('mac', mac, { solo: true })
    await vi.advanceTimersByTimeAsync(250)
    const release = await coordinator.beginAgentActivity()
    coordinator.registerViewer('phone')
    // The agent's page keeps its geometry while it works (browser-viewport.ts · agentHeld).
    expect(coordinator.state).toMatchObject({ scale: 2, agentHeld: true })
    release()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(coordinator.state.scale ?? 1).toBe(1)
  })
})

describe('the Mac’s pixel budget', () => {
  it('lets a whole Mac screen at 2x through, where the shared budget would hold it to 1x', () => {
    const full = { width: 1720, height: 1000, mobile: false, scale: 2 }
    expect(budgetScale(full.width, full.height)).toBe(1)
    expect(capViewportScale(full, 2, LOCAL_VIEWPORT_PIXEL_BUDGET)).toEqual(full)
    expect(capViewportScale(full, 2)).toEqual({ width: 1720, height: 1000, mobile: false })
  })

  it('still holds a view past a whole Mac screen to what the budget allows', () => {
    // 2048x2048 at 1.5x is 9.4 MP, over the 7.7 MP budget: 1x.
    expect(capViewportScale({ width: 2048, height: 2048, mobile: false, scale: 2 }, 2, LOCAL_VIEWPORT_PIXEL_BUDGET).scale).toBeUndefined()
    // 1600x1600 at 1.5x is 5.8 MP: within it.
    expect(capViewportScale({ width: 1600, height: 1600, mobile: false, scale: 2 }, 2, LOCAL_VIEWPORT_PIXEL_BUDGET).scale).toBe(1.5)
  })
})

function instanceSpy(): BrowserInstance {
  return {
    frameListeners: new Set(),
    copyListeners: new Set(),
    dispatchInput: vi.fn(() => Promise.resolve()),
    viewportState: { width: 400, height: 300, mobile: false, revision: 1, ownerId: null, viewerCount: 0, agentHeld: false, transitioning: false },
    registerViewportViewer: vi.fn(),
    unregisterViewportViewer: vi.fn(),
    offerViewport: vi.fn(),
    claimViewport: vi.fn(() => true),
    releaseViewport: vi.fn(),
    onViewportState: vi.fn(() => vi.fn()),
    scaleCeiling: 3
  } as unknown as BrowserInstance
}

function portSpy(): CastPort & { deliver: (data: unknown) => void } {
  let onMessage: (event: { data: unknown }) => void = () => undefined
  return {
    postMessage: vi.fn(),
    on: ((event: string, listener: (event: { data: unknown }) => void) => {
      if (event === 'message') onMessage = listener
    }) as CastPort['on'],
    start: vi.fn(),
    close: vi.fn(),
    deliver: (data) => onMessage({ data })
  }
}

describe('who may ask for a scale of their own', () => {
  it('the Mac’s own port: its scale, solo, within the Mac’s budget', async () => {
    const instance = instanceSpy()
    const port = portSpy()
    createBrowserCastIpc({ enabled: () => true, getInstance: () => Promise.resolve(instance) }).open('card', port)
    await Promise.resolve()
    await Promise.resolve()
    port.deliver({ t: 'viewport-offer', width: 1720, height: 1000, mobile: false, scale: 2 })
    expect(instance.offerViewport).toHaveBeenCalledWith(expect.any(String), { width: 1720, height: 1000, mobile: false, scale: 2 }, { solo: true })
  })

  it('a socket’s viewer (a phone): the shared budget, and no solo ask — as before', () => {
    const instance = instanceSpy()
    const sink: ViewerSink = { sendControl: vi.fn(), frameReady: () => true, sendFrame: vi.fn(), onceReady: vi.fn(), close: vi.fn() }
    const viewer = new CastViewer(sink, vi.fn(), 'card')
    viewer.attach(instance)
    viewer.handleMessage({ t: 'viewport-offer', width: 1720, height: 1000, mobile: false, scale: 2 })
    expect(instance.offerViewport).toHaveBeenCalledWith(viewer.id, { width: 1720, height: 1000, mobile: false })
  })
})
