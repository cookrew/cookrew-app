// A SCREEN THE AGENT USES (main/pixel-instance.ts): a device that fails is
// offline-and-retrying, never an exit; frames flow on cadence; input reaches
// the device in points, and a device that refuses input refuses it in words.
import { describe, expect, it, vi } from 'vitest'
import type { UseStatus } from '../src/shared/use-signal'
import { parseUseUrl } from '../src/shared/use-url'
import type { FieldReport } from '../src/main/page-fields'
import {
  COMPUTER_PACE,
  DRAG_QUIET_MS,
  FOCUS_SETTLE_MS,
  PIXEL_MIN_GAP_MS,
  DeviceBlockedError,
  DeviceGoneError,
  PIXEL_FAST_POLL_MS,
  PIXEL_GONE_POLL_MS,
  PIXEL_HEARTBEAT_MS,
  PIXEL_IDLE_POLL_MS,
  PIXEL_MAX_BACKOFF_MS,
  PIXEL_OPEN_TIMEOUT_MS,
  PIXEL_UNWATCHED_POLL_MS,
  PIXEL_VIDEO_MAX_SIDE,
  PixelInstance,
  type PixelDevice,
  type RemoteGate
} from '../src/main/pixel-instance'
import type { Gesture } from '../src/main/vphone-input'
import type { BrowserInstance } from '../src/main/browser-instance'
import type { CastStatsEntry } from '../src/main/cast-stats-log'
import { CastViewer } from '../src/main/cast-viewer'
import type { RemoteState, RemoteStateId, ViewerWho } from '../src/shared/remote-access'

/** A clock and a scheduler the test turns by hand: run() fires the one pending tick. */
function manual() {
  let now = 1_000
  let pending: { fn: () => void; ms: number } | null = null
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number) => {
      pending = { fn, ms }
      return () => {
        if (pending?.fn === fn) pending = null
      }
    },
    get due(): number | null {
      return pending?.ms ?? null
    },
    async run(): Promise<void> {
      const next = pending
      if (!next) throw new Error('nothing scheduled')
      pending = null
      now += next.ms
      next.fn()
      await new Promise((r) => setTimeout(r, 0))
      await new Promise((r) => setTimeout(r, 0))
    },
    advance(ms: number) {
      now += ms
    }
  }
}

function fakeDevice(kind = 'adb://default') {
  const state = { attached: true, frame: 'AAA', input: true, refusal: null as string | null, opened: 0, gestures: [] as Gesture[] }
  const device: PixelDevice = {
    target: parseUseUrl(kind)!,
    open: async () => {
      if (!state.attached) throw new Error('No Android device is attached')
      state.opened += 1
      return { width: 400, height: 800 }
    },
    capture: async () => {
      if (!state.attached) throw new Error('adb: device not found')
      return { jpeg: state.frame }
    },
    perform: async (g) => {
      state.gestures.push(g)
    },
    inputRefusal: () => state.refusal
  }
  return { state, device }
}

describe('PixelInstance', () => {
  it('opens offline when the device is away, says why, backs off, and comes back live to the same viewers', async () => {
    const clock = manual()
    const { state, device } = fakeDevice()
    state.attached = false
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    const statuses: UseStatus[] = []
    const frames: string[] = []
    let exited = false
    instance.onExit = () => {
      exited = true
    }
    instance.statusListeners.add((s) => statuses.push(s))
    instance.frameListeners.add((jpeg) => frames.push(jpeg))

    await instance.start()
    expect(instance.status).toMatchObject({ state: 'offline', message: 'No Android device is attached' })
    expect(clock.due).toBe(PIXEL_IDLE_POLL_MS)
    await clock.run()
    expect(clock.due).toBe(PIXEL_IDLE_POLL_MS * 2)
    for (let i = 0; i < 6; i += 1) await clock.run()
    expect(clock.due).toBe(PIXEL_MAX_BACKOFF_MS)
    expect(exited).toBe(false)
    expect(frames).toEqual([])

    state.attached = true
    await clock.run()
    expect(instance.status.state).toBe('live')
    expect(frames).toEqual(['AAA'])
    expect(clock.due).toBe(PIXEL_IDLE_POLL_MS)
    // One status per change, not per tick.
    expect(statuses.map((s) => s.state)).toEqual(['offline', 'live'])
    // Pulled again mid-stream: offline, then reopened on return.
    state.attached = false
    await clock.run()
    expect(instance.status.state).toBe('offline')
    state.attached = true
    await clock.run()
    expect(instance.status.state).toBe('live')
    expect(state.opened).toBe(2)
    expect(exited).toBe(false)
    await instance.stop()
  })

  it('idles at one frame every few seconds while nobody watches, and wakes for a viewer', async () => {
    const clock = manual()
    const { device } = fakeDevice()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    expect(clock.due).toBe(PIXEL_UNWATCHED_POLL_MS)
    instance.frameListeners.add(() => undefined)
    instance.registerViewportViewer('phone')
    expect(clock.due).toBe(PIXEL_FAST_POLL_MS)
    await clock.run()
    expect(clock.due).toBe(PIXEL_IDLE_POLL_MS)
    await instance.stop()
  })

  it('captures sharper and larger while a viewer encodes the frames again (H.264), and as before once it lets go', async () => {
    const clock = manual()
    const { device } = fakeDevice()
    const wants: unknown[] = []
    const capture = device.capture.bind(device)
    device.capture = async (want) => {
      wants.push(want)
      return capture(want)
    }
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    instance.registerViewportViewer('phone')
    instance.registerViewportViewer('desk')
    expect(instance.frameQualityInUse).toBe(0)
    instance.preferSourceQuality('phone', 90)
    instance.preferSourceQuality('desk', 80)
    await clock.run()
    expect(wants.at(-1)).toEqual({ quality: 90, maxSide: PIXEL_VIDEO_MAX_SIDE })
    expect(instance.frameQualityInUse).toBe(90)
    // The sharpest asker left: the next sharpest stands; nobody asking: the device's own.
    instance.unregisterViewportViewer('phone')
    await clock.run()
    expect(wants.at(-1)).toEqual({ quality: 80, maxSide: PIXEL_VIDEO_MAX_SIDE })
    instance.preferSourceQuality('desk', null)
    await clock.run()
    expect(wants.at(-1)).toBeUndefined()
    await instance.stop()
  })

  it('sends a changed frame at once and an unchanged one only on the heartbeat', async () => {
    const clock = manual()
    const { state, device } = fakeDevice()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    const frames: string[] = []
    instance.frameListeners.add((jpeg) => frames.push(jpeg))
    await instance.start()
    expect(frames).toEqual(['AAA'])
    await clock.run() // +800 ms ≥ heartbeat: resent
    expect(frames).toHaveLength(2)
    state.frame = 'BBB'
    await clock.run()
    expect(frames.at(-1)).toBe('BBB')
    expect(PIXEL_HEARTBEAT_MS).toBeLessThan(PIXEL_IDLE_POLL_MS + 1)
    await instance.stop()
  })

  it('says how long each new picture was in the making to the viewer that reports, and nothing of one that stood still', async () => {
    const clock = manual()
    const { state, device } = fakeDevice()
    let takes = 0
    const slow: PixelDevice = { ...device, capture: async () => (clock.advance(takes), { jpeg: state.frame }) }
    const instance = new PixelInstance({ url: 'adb://default', device: slow, now: clock.now, schedule: clock.schedule })
    const entries: CastStatsEntry[] = []
    const viewer = new CastViewer(
      { sendControl: () => undefined, sendFrame: () => undefined, frameReady: () => true, onceReady: () => undefined, close: () => undefined },
      () => undefined, 'card', undefined, { report: (entry) => void entries.push(entry) }
    )
    vi.spyOn(Date, 'now').mockImplementation(clock.now)
    const report = (): void => {
      clock.advance(2500)
      viewer.handleMessage({ t: 'stats', line: 'relay', codec: 'jpeg', windowMs: 2500, frames: 3, painted: 3, kbps: 1, frameKB: 1, paintP50: 1, paintP95: 1, inputP50: 0, inputP95: 0, inputs: 0, dpr: 1, scale: 1 })
    }
    try {
      viewer.attach(instance as unknown as BrowserInstance)
      await instance.start()
      for (const [frame, ms] of [['B', 40], ['B', 9], ['C', 60], ['D', 50]] as const) {
        state.frame = frame
        takes = ms
        await clock.run()
      }
      report()
      expect(entries[0].capture).toEqual({ pictures: 3, p50: 50, p95: 60, named: 0, byNameRefused: 0 })
      takes = 5
      await clock.run() // the same picture again
      report()
      expect(entries[1].capture).toEqual({ pictures: 0, p50: 0, p95: 0, named: 0, byNameRefused: 0 })
    } finally {
      vi.restoreAllMocks()
      viewer.close()
      await instance.stop()
    }
  })

  it('maps a viewer tap to a device tap in points and polls fast after it', async () => {
    const clock = manual()
    const { state, device } = fakeDevice()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 200, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 101, y: 201, button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 0))
    expect(state.gestures).toEqual([{ method: 'input.tap', params: { x: 101, y: 201 } }])
    expect(clock.due).toBe(PIXEL_FAST_POLL_MS)
    await instance.stop()
  })

  it("a mouse's double click on a computer card goes with its count; a phone card's does not", async () => {
    for (const [url, count] of [['screen://main', 2], ['adb://default', undefined]] as const) {
      const clock = manual()
      const { state, device } = fakeDevice(url)
      const instance = new PixelInstance({ url, device, now: clock.now, schedule: clock.schedule })
      await instance.start()
      for (const type of ['mousePressed', 'mouseReleased']) instance.dispatchInput('Input.dispatchMouseEvent', { type, x: 9, y: 9, button: 'left', clickCount: 2 })
      await new Promise((r) => setTimeout(r, 0))
      expect(state.gestures[0]?.params.count, url).toBe(count)
      await instance.stop()
    }
  })

  it('scrolls that wait behind a slow hand are one scroll of their sum, in their place among the presses', async () => {
    const clock = manual()
    const { state, device } = fakeDevice('screen://main')
    const landed: Array<() => void> = []
    const slow: PixelDevice = {
      ...device,
      perform: (g) => {
        state.gestures.push(g)
        return new Promise((resolve) => landed.push(resolve))
      }
    }
    const instance = new PixelInstance({ url: 'screen://main', device: slow, now: clock.now, schedule: clock.schedule })
    await instance.start()
    const wheel = (x: number, deltaX: number, deltaY: number): void => instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y: 50, deltaX, deltaY })
    const press = (type: string): void => instance.dispatchInput('Input.dispatchMouseEvent', { type, x: 9, y: 9, button: 'left', clickCount: 1 })
    const settled = async (): Promise<void> => {
      for (let i = 0; i < 12; i += 1) {
        await new Promise((r) => setTimeout(r, 0))
        landed.shift()?.()
      }
    }
    wheel(50, 0, 10)
    await new Promise((r) => setTimeout(r, 0))
    // The hand holds the first one. These wait for it.
    for (let i = 0; i < 20; i += 1) wheel(50, 1, 10)
    wheel(80, 0, 5)
    press('mousePressed')
    press('mouseReleased')
    wheel(80, 0, 5)
    await settled()
    expect(state.gestures).toEqual([
      { method: 'input.scroll', params: { x: 50, y: 50, dx: 0, dy: 10 } },
      { method: 'input.scroll', params: { x: 50, y: 50, dx: 20, dy: 200 } },
      { method: 'input.scroll', params: { x: 80, y: 50, dx: 0, dy: 5 } },
      { method: 'input.tap', params: { x: 9, y: 9 } },
      { method: 'input.scroll', params: { x: 80, y: 50, dx: 0, dy: 5 } }
    ])
    await instance.stop()
  })

  it('a computer card scrolls its wheel; a phone card swipes it', async () => {
    for (const [url, method] of [
      ['screen://main', 'input.scroll'],
      ['adb://default', 'input.swipe']
    ] as const) {
      const clock = manual()
      const { state, device } = fakeDevice(url)
      const instance = new PixelInstance({ url, device, now: clock.now, schedule: clock.schedule })
      await instance.start()
      instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 50, y: 50, deltaX: 0, deltaY: 120 })
      await new Promise((r) => setTimeout(r, 0))
      expect(state.gestures[0]?.method, url).toBe(method)
      await instance.stop()
    }
  })

  it('a device that refuses input drops viewer input and tells the agent why', async () => {
    const clock = manual()
    const { state, device } = fakeDevice('screen://main')
    state.refusal = 'Driving this Mac is off'
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    expect(instance.status).toMatchObject({ state: 'live', input: false })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 1, button: 'left', clickCount: 1 })
    await expect(instance.act([{ method: 'input.tap', params: { x: 1, y: 1 } }])).rejects.toThrow('Driving this Mac is off')
    expect(state.gestures).toEqual([])
    await instance.stop()
  })

  it('calls the device as a method, so a class device keeps its own state', async () => {
    const clock = manual()
    const seen: string[] = []
    class SerialDevice {
      readonly target = parseUseUrl('adb://default')!
      private readonly serial = 'R58M'
      async open() {
        return { width: 10, height: 10 }
      }
      async capture() {
        return { jpeg: 'A' }
      }
      async perform(_g: Gesture) {
        seen.push(this.serial)
      }
    }
    const instance = new PixelInstance({ url: 'adb://default', device: new SerialDevice(), now: clock.now, schedule: clock.schedule })
    await instance.start()
    await instance.act([{ method: 'input.tap', params: { x: 1, y: 1 } }])
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 1, button: 'left', clickCount: 1 })
    await instance.act([])
    expect(seen).toEqual(['R58M', 'R58M'])
    await instance.stop()
  })

  it('act resolves once the device took every gesture, in order, and surfaces a failure', async () => {
    const clock = manual()
    const { state, device } = fakeDevice()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    await instance.act([
      { method: 'input.tap', params: { x: 1, y: 2 } },
      { method: 'input.type', params: { text: 'hi' } }
    ])
    expect(state.gestures.map((g) => g.method)).toEqual(['input.tap', 'input.type'])
    device.perform = async () => {
      throw new Error('adb: closed')
    }
    await expect(instance.act([{ method: 'input.tap', params: { x: 1, y: 2 } }])).rejects.toThrow('adb: closed')
    await instance.stop()
  })

  it('a screen is not a page: evaluate refuses in words, and the size is the device’s', async () => {
    const clock = manual()
    const { device } = fakeDevice()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    await expect(instance.evaluate('1')).rejects.toThrow(/screen, not a web page/)
    expect(instance.viewport).toEqual({ width: 400, height: 800 })
    expect(await instance.snapshot()).toBe('AAA')
    expect(instance.claimViewport('v', { width: 1, height: 1, mobile: false })).toBe(false)
    await instance.stop()
    expect(clock.due).toBeNull()
  })

  it('a device that never answers is offline with a reason, not connecting forever', async () => {
    vi.useFakeTimers()
    try {
      const { device } = fakeDevice()
      device.open = () => new Promise(() => undefined)
      const instance = new PixelInstance({ url: 'adb://default', device })
      const started = instance.start()
      await vi.advanceTimersByTimeAsync(PIXEL_OPEN_TIMEOUT_MS + 1)
      await started
      expect(instance.status).toMatchObject({ state: 'offline', message: 'the device did not answer in 15 s' })
      await instance.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('PixelInstance · a computer screen is watched, not sampled (COMPUTER_PACE)', () => {
  /** A screen whose every capture takes `takes` ms of the manual clock, and whose gestures can be held. */
  function pacedScreen(clock: ReturnType<typeof manual>, takes: number) {
    const { state, device } = fakeDevice('screen://main')
    let release: (() => void) | null = null
    const paced: PixelDevice = {
      ...device,
      pace: COMPUTER_PACE,
      capture: async () => {
        clock.advance(takes)
        return { jpeg: state.frame }
      },
      perform: (g) => {
        state.gestures.push(g)
        return new Promise<void>((resolve) => {
          release = resolve
        })
      }
    }
    return { state, device: paced, land: () => release?.() }
  }

  it('counts its period from the start of a frame, so a slow capture costs no extra wait', async () => {
    const clock = manual()
    const { device } = pacedScreen(clock, 180)
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    instance.frameListeners.add(() => undefined)
    await instance.start()
    expect(clock.due).toBe(COMPUTER_PACE.watchedMs - 180)
    // A phone's 800 ms gap after a 180 ms frame was ~1 fps; this is one every 250 ms.
    await clock.run()
    expect(clock.due).toBe(COMPUTER_PACE.watchedMs - 180)
    await instance.stop()
  })

  it('never goes back to back with no gap, and nobody watching is the slow unwatched poll', async () => {
    const clock = manual()
    const { device } = pacedScreen(clock, 400)
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    const listener = (): void => undefined
    instance.frameListeners.add(listener)
    await instance.start()
    expect(clock.due).toBe(PIXEL_MIN_GAP_MS)
    instance.frameListeners.delete(listener)
    await clock.run()
    expect(clock.due).toBe(PIXEL_UNWATCHED_POLL_MS)
    await instance.stop()
  })

  it('looks again settleMs after a gesture LANDS, not 150 ms after it was queued', async () => {
    const clock = manual()
    const { state, device, land } = pacedScreen(clock, 50)
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    instance.frameListeners.add(() => undefined)
    await instance.start()
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 20, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 20, button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 0))
    expect(state.gestures).toHaveLength(1)
    expect(clock.due).toBe(PIXEL_FAST_POLL_MS)
    land()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(clock.due).toBe(COMPUTER_PACE.settleMs)
    // Then the fast pace for the next few seconds, from each frame's start.
    await clock.run()
    expect(clock.due).toBe(COMPUTER_PACE.fastMs - 50)
    await instance.stop()
  })

  it('a gesture that lands mid-capture gets a frame right after that one, which may predate it', async () => {
    const clock = manual()
    const { state, device: base, land } = pacedScreen(clock, 0)
    const held: { finish: () => void } = { finish: () => undefined }
    const device: PixelDevice = {
      ...base,
      capture: () =>
        new Promise((resolve) => {
          held.finish = () => resolve({ jpeg: state.frame })
        })
    }
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    instance.frameListeners.add(() => undefined)
    const started = instance.start()
    await new Promise((r) => setTimeout(r, 0))
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 1, button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 0))
    land()
    await new Promise((r) => setTimeout(r, 0))
    held.finish()
    await started
    await new Promise((r) => setTimeout(r, 0))
    expect(clock.due).toBe(COMPUTER_PACE.settleMs)
    await instance.stop()
  })

  it('a phone keeps its gap after each frame', async () => {
    const clock = manual()
    const { device } = fakeDevice()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    instance.frameListeners.add(() => undefined)
    await instance.start()
    expect(device.pace).toBeUndefined()
    expect(clock.due).toBe(PIXEL_IDLE_POLL_MS)
    await instance.stop()
  })
})

describe('PixelInstance · where the focus is, for a phone’s keyboard (T4)', () => {
  const report = (editable: boolean): FieldReport => ({
    focus: { editable, rect: editable ? [10, 20, 100, 30] : null, mode: 'text' },
    fields: editable ? [{ rect: [10, 20, 100, 30], mode: 'text' }] : []
  })
  const settle = () => new Promise((r) => setTimeout(r, FOCUS_SETTLE_MS + 40))

  it('tells a watcher now, and again once a gesture has landed and the app has moved its focus', async () => {
    const clock = manual()
    const { device } = fakeDevice('screen://main')
    let focused = false
    let reads = 0
    const instance = new PixelInstance({
      url: 'screen://main',
      device: {
        ...device,
        focusedField: async () => {
          reads += 1
          return report(focused)
        }
      },
      now: clock.now,
      schedule: clock.schedule
    })
    await instance.start()
    const told: FieldReport[] = []
    const unwatch = instance.watchFields((r) => told.push(r))
    await new Promise((r) => setTimeout(r, 0))
    expect(told.map((r) => r.focus.editable)).toEqual([false])
    // The tap focuses a field on the Mac.
    focused = true
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 50, y: 30, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 50, y: 30, button: 'left', clickCount: 1 })
    await settle()
    expect(told.map((r) => r.focus.editable)).toEqual([false, true])
    expect(told[1].fields[0].rect).toEqual([10, 20, 100, 30])
    // Nobody watching: nothing is read.
    unwatch()
    const before = reads
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 5, button: 'left', clickCount: 1 })
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 5, button: 'left', clickCount: 1 })
    await settle()
    expect(reads).toBe(before)
    await instance.stop()
  })

  it('a focus that cannot be read is no report, and a device with no reader is watched for nothing', async () => {
    const clock = manual()
    const { device } = fakeDevice('screen://main')
    const failing = new PixelInstance({
      url: 'screen://main',
      device: { ...device, focusedField: async () => Promise.reject(new Error('no Accessibility grant')) },
      now: clock.now,
      schedule: clock.schedule
    })
    const told: FieldReport[] = []
    failing.watchFields((r) => told.push(r))
    await new Promise((r) => setTimeout(r, 0))
    expect(told).toEqual([])
    await failing.stop()
    const plain = new PixelInstance({ url: 'adb://default', device: fakeDevice().device, now: clock.now, schedule: clock.schedule })
    plain.watchFields((r) => told.push(r))
    await new Promise((r) => setTimeout(r, 0))
    expect(told).toEqual([])
    await plain.stop()
  })
})

describe('PixelInstance · a device that is gone for good', () => {
  const gone = () => {
    const clock = manual()
    let alive = false
    const opened = { count: 0 }
    const device: PixelDevice = {
      target: parseUseUrl('window://Safari?id=4')!,
      open: async () => {
        opened.count += 1
        if (!alive) throw new DeviceGoneError('window', "'Safari' closed")
        return { width: 100, height: 100 }
      },
      capture: async () => ({ jpeg: 'AAA' })
    }
    const instance = new PixelInstance({ url: 'window://Safari?id=4', device, now: clock.now, schedule: clock.schedule })
    return { clock, instance, opened, revive: () => (alive = true) }
  }

  it('tells its viewers it is gone, and stops spending a helper process every few seconds on it', async () => {
    const { clock, instance } = gone()
    await instance.start()
    expect(instance.status).toMatchObject({ state: 'offline', message: "'Safari' closed", gone: 'window' })
    expect(clock.due).toBe(PIXEL_GONE_POLL_MS)
  })

  it('is still a card: a viewer arriving looks again, and a device back is live with gone cleared', async () => {
    const { clock, instance, opened, revive } = gone()
    await instance.start()
    instance.registerViewportViewer('v1')
    expect(clock.due).toBe(PIXEL_FAST_POLL_MS)
    await clock.run()
    expect(opened.count).toBe(2)
    revive()
    await clock.run()
    expect(instance.status.state).toBe('live')
    expect(instance.status.gone).toBeUndefined()
  })

  it('an ordinary failure carries no gone', async () => {
    const { state, device } = fakeDevice()
    state.attached = false
    const clock = manual()
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    expect(instance.status.gone).toBeUndefined()
  })
})


describe('a screen behind the remote desk', () => {
  const phone: ViewerWho = { key: 'device:p', name: 'Pixel', here: false }
  const state = (id: RemoteStateId): RemoteState => ({
    id, platform: 'darwin', then: null, detail: null, lastSeenAt: null, until: null, waiting: false,
    build: { settingsName: 'Electron', sourceBuild: true, restart: 'by-hand', agents: 'keep' }
  })

  function rig(over: Partial<RemoteGate> = {}) {
    const clock = manual()
    const gestures: Gesture[] = []
    let blocked: RemoteState | null = null
    const allow = new Set<string>()
    const remote: RemoteGate = {
      blocked: async () => blocked,
      inputRefusal: () => null,
      agentRefusal: () => null,
      mayDrive: (who) => allow.has(who.key),
      cardControl: (who) => ({ switchOn: true, until: allow.has(who.key) ? 99 : null, heldBy: null, awake: false, machine: 'darwin' }),
      admit: () => null,
      enter: () => () => undefined,
      ...over
    }
    const device: PixelDevice = {
      target: parseUseUrl('screen://main')!,
      remote,
      open: async () => ({ width: 1000, height: 800 }),
      capture: async () => {
        if (blocked) throw new DeviceBlockedError(blocked)
        return { jpeg: `frame-${clock.now()}` }
      },
      perform: async (gesture) => void gestures.push(gesture)
    }
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    // Somebody is watching: with nobody, nothing is read at all (pixel-rest.test.ts).
    instance.frameListeners.add(() => undefined)
    return { clock, gestures, instance, allow, block: (next: RemoteState | null) => (blocked = next) }
  }

  const tap = (instance: PixelInstance, who?: ViewerWho): void => {
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 10, button: 'left' }, who)
    instance.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 10, button: 'left' }, who)
  }

  it('a right click waits at the same door as a tap: the switch and control, asked again when its turn comes', async () => {
    const { gestures, instance, allow } = rig()
    await instance.start()
    const right = (who?: ViewerWho): void => {
      for (const type of ['mousePressed', 'mouseReleased']) instance.dispatchInput('Input.dispatchMouseEvent', { type, x: 10, y: 10, button: 'right' }, who)
    }
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
    right(phone)
    right()
    await settle()
    expect(gestures).toEqual([])
    allow.add(phone.key)
    right(phone)
    await settle()
    expect(gestures).toEqual([{ method: 'input.tap', params: { x: 10, y: 10, button: 'right' } }])
    right(phone)
    allow.delete(phone.key) // given back while it waited
    await settle()
    expect(gestures).toHaveLength(1)
    await instance.stop()
  })

  it('says the state on the card, in words, and keeps the time of the last real frame', async () => {
    const { clock, instance, block } = rig()
    await instance.start()
    const seen = clock.now()
    block(state('locked'))
    await clock.run()
    expect(instance.status.state).toBe('offline')
    expect(instance.status.remote?.id).toBe('locked')
    expect(instance.status.remote?.lastSeenAt).toBe(seen)
    expect(instance.status.message).toContain('locked')
  })

  it('never keeps a stale frame: a blocked card has nothing to show or to screenshot', async () => {
    const { clock, instance, block } = rig()
    await instance.start()
    expect(await instance.snapshot()).not.toBeNull()
    block(state('locked'))
    await clock.run()
    expect(await instance.snapshot()).toBeNull()
  })

  it('recovers by itself when the lock lifts, with the same viewers', async () => {
    const { clock, instance, block } = rig()
    const frames = vi.fn()
    instance.frameListeners.add(frames)
    await instance.start()
    block(state('locked'))
    await clock.run()
    frames.mockClear()
    block(null)
    await clock.run()
    expect(instance.status.state).toBe('live')
    expect(instance.status.remote).toBeUndefined()
    expect(frames).toHaveBeenCalled()
  })

  it('wake() looks at once instead of waiting out the backoff', async () => {
    const { clock, instance, block } = rig()
    await instance.start()
    block(state('locked'))
    await clock.run()
    instance.frameListeners.add(() => undefined)
    block(null)
    instance.wake()
    expect(clock.due).toBe(PIXEL_FAST_POLL_MS)
  })

  it('input needs a named viewer who may drive: no name, no input', async () => {
    const { clock, gestures, instance, allow } = rig()
    await instance.start()
    tap(instance)
    tap(instance, phone)
    await clock.run()
    expect(gestures).toEqual([])
    allow.add(phone.key)
    tap(instance, phone)
    await new Promise((r) => setTimeout(r, 0))
    expect(gestures.map((g) => g.method)).toEqual(['input.tap'])
  })

  it('no viewer input goes to a screen that is not live', async () => {
    const { clock, gestures, instance, allow, block } = rig()
    allow.add(phone.key)
    await instance.start()
    block(state('locked'))
    await clock.run()
    tap(instance, phone)
    await new Promise((r) => setTimeout(r, 0))
    expect(gestures).toEqual([])
  })

  it('each viewer reads its own input and control off the same status', async () => {
    const { instance, allow } = rig()
    await instance.start()
    allow.add(phone.key)
    expect(instance.statusFor(instance.status, phone)).toMatchObject({ input: true, control: { until: 99 } })
    expect(instance.statusFor(instance.status, { key: 'other', name: 'x', here: false })).toMatchObject({ input: false, control: { until: null } })
  })

  it('after Stop an agent gets no picture, and its queued gestures do not run', async () => {
    let stopped = false
    const { instance, gestures } = rig({ agentRefusal: () => (stopped ? 'Stopped at the Mac' : null), admit: () => (stopped ? { message: 'Stopped', state: state('stopped') } : null) })
    await instance.start()
    await instance.look()
    const acting = instance.act([{ method: 'input.tap', params: { x: 1, y: 1 } }, { method: 'input.tap', params: { x: 2, y: 2 } }])
    stopped = true
    await acting
    expect(gestures).toEqual([])
    expect(await instance.snapshot()).toBeNull()
  })

  it('a card with no desk behind it is unchanged', async () => {
    const clock = manual()
    const gestures: Gesture[] = []
    const device: PixelDevice = {
      target: parseUseUrl('adb://default')!,
      open: async () => ({ width: 400, height: 800 }),
      capture: async () => ({ jpeg: 'x' }),
      perform: async (gesture) => void gestures.push(gesture)
    }
    const instance = new PixelInstance({ url: 'adb://default', device, now: clock.now, schedule: clock.schedule })
    await instance.start()
    tap(instance)
    await new Promise((r) => setTimeout(r, 0))
    expect(gestures).toHaveLength(1)
    expect(instance.statusFor(instance.status, phone)).toBe(instance.status)
  })

  it('refreshStatus tells the viewers again, so a grant reaches them without a device change', async () => {
    const { instance } = rig()
    const heard = vi.fn()
    await instance.start()
    instance.statusListeners.add(heard)
    instance.refreshStatus()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a copy on the Mac reaches the viewer that asked, from the machine clipboard', async () => {
    const clock = manual()
    const copied = vi.fn()
    const device: PixelDevice = {
      target: parseUseUrl('screen://main')!,
      remote: { blocked: async () => null, inputRefusal: () => null, agentRefusal: () => null, mayDrive: () => true, cardControl: () => ({ switchOn: true, until: 1, heldBy: null, awake: false, machine: 'darwin' }), admit: () => null, enter: () => () => undefined },
      open: async () => ({ width: 100, height: 100 }),
      capture: async () => ({ jpeg: 'x' }),
      perform: async () => undefined,
      readClipboard: () => '123456'
    }
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule, copyDelayMs: 0 })
    instance.copyListeners.add(copied)
    instance.frameListeners.add(() => undefined)
    await instance.start()
    instance.dispatchInput('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', modifiers: 2 }, phone)
    await new Promise((r) => setTimeout(r, 5))
    expect(copied).toHaveBeenCalledWith('123456')
  })

  // Windows under MyGo (W3): only the app can read the clipboard, so the read is an ask.
  it('a copy the app reads reaches the viewer when the app answers, and a failed read reaches nobody', async () => {
    const clock = manual()
    const copied = vi.fn()
    const answers: Array<{ resolve: (text: string) => void; reject: (error: Error) => void }> = []
    const read = vi.fn(() => new Promise<string>((resolve, reject) => answers.push({ resolve, reject })))
    const device: PixelDevice = {
      target: parseUseUrl('screen://main')!,
      remote: { blocked: async () => null, inputRefusal: () => null, agentRefusal: () => null, mayDrive: () => true, cardControl: () => ({ switchOn: true, until: 1, heldBy: null, awake: false, machine: 'darwin' }), admit: () => null, enter: () => () => undefined },
      open: async () => ({ width: 100, height: 100 }),
      capture: async () => ({ jpeg: 'x' }),
      perform: async () => undefined,
      readClipboard: read
    }
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule, copyDelayMs: 0 })
    instance.copyListeners.add(copied)
    instance.frameListeners.add(() => undefined)
    await instance.start()
    const chord = () => instance.dispatchInput('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', modifiers: 2 }, phone)
    chord()
    await new Promise((r) => setTimeout(r, 5))
    expect(read).toHaveBeenCalledTimes(1)
    expect(copied).not.toHaveBeenCalled()
    answers[0].resolve('复制：你好 𠀀')
    await new Promise((r) => setTimeout(r, 0))
    expect(copied).toHaveBeenCalledWith('复制：你好 𠀀')
    chord()
    await new Promise((r) => setTimeout(r, 5))
    answers[1].reject(new Error('the clipboard is busy'))
    await new Promise((r) => setTimeout(r, 0))
    expect(copied).toHaveBeenCalledTimes(1)
  })
})

describe('PixelInstance · a live drag on a device with a real pointer', () => {
  const held = { button: 'left', buttons: 1 }

  function dragRig() {
    const clock = manual()
    const calls: string[] = []
    const waits: Array<() => void> = []
    const device: PixelDevice = {
      target: parseUseUrl('screen://main')!,
      open: async () => ({ width: 1000, height: 800 }),
      capture: async () => ({ jpeg: `frame-${clock.now()}` }),
      perform: async (gesture) => void calls.push(gesture.method),
      pointer: async (call) => {
        calls.push(`${call.method} ${call.params.x},${call.params.y}`)
        // The hand is slow on the press: what arrives meanwhile waits its turn.
        if (call.method === 'input.down') await new Promise<void>((resolve) => waits.push(resolve))
      }
    }
    const instance = new PixelInstance({ url: 'screen://main', device, now: clock.now, schedule: clock.schedule })
    instance.frameListeners.add(() => undefined)
    const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}): void =>
      instance.dispatchInput('Input.dispatchMouseEvent', { type, x, y, ...extra })
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
    }
    return { instance, calls, mouse, settle, free: () => waits.splice(0).forEach((resolve) => resolve()) }
  }

  it('hands the device the newest move, not a backlog, and the release after it', async () => {
    const { instance, calls, mouse, settle, free } = dragRig()
    await instance.start()
    mouse('mousePressed', 100, 100, { button: 'left' })
    mouse('mouseMoved', 150, 100, held)
    mouse('mouseMoved', 200, 100, held)
    mouse('mouseMoved', 300, 100, held)
    mouse('mouseReleased', 320, 100, { button: 'left' })
    await settle()
    expect(calls).toEqual(['input.down 100,100'])
    free()
    await settle()
    expect(calls).toEqual(['input.down 100,100', 'input.move 300,100', 'input.up 320,100'])
    // A press and release in one place is still a tap.
    mouse('mousePressed', 10, 10, { button: 'left' })
    mouse('mouseReleased', 10, 10, { button: 'left' })
    await settle()
    expect(calls[calls.length - 1]).toBe('input.tap')
    await instance.stop()
  })

  it('a move of the next drag never joins the one before it', async () => {
    const { instance, calls, mouse, settle, free } = dragRig()
    await instance.start()
    mouse('mousePressed', 100, 100, { button: 'left' })
    mouse('mouseMoved', 150, 100, held)
    mouse('mouseReleased', 150, 100, { button: 'left' })
    mouse('mousePressed', 500, 500, { button: 'left' })
    mouse('mouseMoved', 560, 500, held)
    mouse('mouseMoved', 600, 500, held)
    await settle()
    free()
    await settle()
    free()
    await settle()
    expect(calls).toEqual(['input.down 100,100', 'input.move 150,100', 'input.up 150,100', 'input.down 500,500', 'input.move 600,500'])
    await instance.stop()
  })

  it('lets go of a drag whose viewer went quiet', async () => {
    const { instance, calls, mouse, settle, free } = dragRig()
    await instance.start()
    vi.useFakeTimers()
    try {
      mouse('mousePressed', 100, 100, { button: 'left' })
      mouse('mouseMoved', 150, 100, held)
      free()
      await vi.advanceTimersByTimeAsync(DRAG_QUIET_MS - 1)
      free()
      expect(calls).not.toContain('input.up 150,100')
      await vi.advanceTimersByTimeAsync(2)
      free()
      await vi.advanceTimersByTimeAsync(1)
    } finally {
      vi.useRealTimers()
    }
    await settle()
    expect(calls).toEqual(['input.down 100,100', 'input.move 150,100', 'input.up 150,100'])
    await instance.stop()
  })
})
