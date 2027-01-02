// A VIEWER THAT IS OUT OF SIGHT COSTS NOTHING (main/cast-viewer.ts · seen). Its line stays up; a
// screen nobody else looks at is not captured, a page is watched by nobody, and no picture is
// made or sent for it, whoever else looks. The clock is the test's.
import { describe, expect, it } from 'vitest'
import { CastViewer, type ViewerSink } from '../src/main/cast-viewer'
import type { BrowserInstance } from '../src/main/browser-instance'
import { PixelInstance, type PixelDevice } from '../src/main/pixel-instance'
import { parseUseUrl } from '../src/shared/use-url'

const settle = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
}

function screen() {
  let now = 1_000
  let captures = 0
  const timers: Array<{ fn: () => void; at: number; live: boolean }> = []
  const device: PixelDevice = {
    target: parseUseUrl('screen://main')!,
    remote: {
      blocked: async () => null,
      inputRefusal: () => null,
      agentRefusal: () => null,
      mayDrive: () => true,
      cardControl: () => ({ switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' }),
      admit: () => null,
      enter: () => () => undefined
    },
    open: async () => ({ width: 1000, height: 800 }),
    capture: async () => ({ jpeg: Buffer.from(`frame ${(captures += 1)}`).toString('base64') })
  }
  const instance = new PixelInstance({
    url: 'screen://main',
    device,
    now: () => now,
    schedule: (fn, ms) => {
      const timer = { fn, at: now + ms, live: true }
      timers.push(timer)
      return () => void (timer.live = false)
    }
  })
  return {
    instance: instance as unknown as BrowserInstance,
    captures: () => captures,
    /** Runs what is due over `ms`, in order. */
    async pass(ms: number): Promise<void> {
      const end = now + ms
      for (;;) {
        const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        next.live = false
        now = Math.max(now, next.at)
        next.fn()
        await settle()
      }
      now = end
    }
  }
}

function look(instance: BrowserInstance | null) {
  let frames = 0
  const sink: ViewerSink = { sendControl: () => undefined, frameReady: () => true, sendFrame: () => void (frames += 1), onceReady: () => undefined, close: () => undefined }
  const viewer = new CastViewer(sink, () => undefined, 'b1')
  // As every view does while its line opens.
  viewer.handleMessage({ t: 'viewport-offer', width: 1000, height: 800, mobile: false })
  if (instance) viewer.attach(instance)
  return { viewer, sight: (hidden: unknown) => viewer.handleMessage({ t: 'visibility', hidden }), taken: (): number => [frames, (frames = 0)][0] }
}

describe('a screen', () => {
  it('is not captured while its one viewer is out of sight, and is again at once when it is back', async () => {
    const mac = screen()
    const phone = look(mac.instance)
    await mac.pass(5_000)
    expect(phone.taken()).toBeGreaterThan(3)
    phone.sight(true)
    await settle()
    const before = mac.captures()
    await mac.pass(30_000)
    expect(mac.captures()).toBe(before)
    expect(phone.taken()).toBe(0)
    phone.sight(false)
    await mac.pass(1_000)
    expect(mac.captures()).toBeGreaterThan(before)
    expect(phone.taken()).toBeGreaterThan(0)
    phone.viewer.close()
  })

  it('goes on for another viewer, and sends nothing to the one that does not look', async () => {
    const mac = screen()
    const [phone, desk] = [look(mac.instance), look(mac.instance)]
    phone.sight(true)
    await mac.pass(5_000)
    phone.taken()
    desk.taken()
    await mac.pass(5_000)
    expect(phone.taken()).toBe(0)
    expect(desk.taken()).toBeGreaterThan(3)
    phone.viewer.close()
    desk.viewer.close()
  })

  it('hears of a viewer hidden before its page was up', async () => {
    const mac = screen()
    const phone = look(null)
    phone.sight(true)
    phone.viewer.attach(mac.instance)
    await settle()
    const before = mac.captures()
    await mac.pass(5_000)
    expect(mac.captures()).toBe(before)
    phone.viewer.close()
  })
})

describe('a page', () => {
  it('has nobody listening for its pictures while its viewer is out of sight; its viewport stays that viewer\'s', () => {
    const frameListeners = new Set<unknown>()
    let viewers = 0
    const offered: unknown[] = []
    const page = {
      viewportState: { width: 390, height: 700, mobile: true, revision: 1, transitioning: false, agentHeld: false, owner: 'none' },
      frameListeners,
      registerViewportViewer: () => void (viewers += 1),
      offerViewport: (_id: string, metrics: unknown) => void offered.push(metrics),
      unregisterViewportViewer: () => void (viewers -= 1),
      onViewportState: () => () => undefined,
      dispatchInput: async () => undefined
    } as unknown as BrowserInstance
    const phone = look(page)
    expect(frameListeners.size).toBe(1)
    // The offer it made while its line opened is the page's as it attaches (cast-first-size.test.ts).
    expect(offered).toEqual([{ width: 1000, height: 800, mobile: false }])
    phone.sight(true)
    phone.sight(true)
    expect([frameListeners.size, viewers]).toEqual([0, 1])
    phone.sight(false)
    expect([frameListeners.size, viewers]).toEqual([1, 1])
    phone.viewer.close()
    phone.sight(false)
    expect([frameListeners.size, viewers]).toEqual([0, 0])
  })
})
