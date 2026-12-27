// A SCREEN IS CAPTURED AS LARGE AS IT IS SHOWN (main/pixel-instance.ts · captureWant). Each view
// says its box and the pixels it has for a point of it, times its zoom; the capture is the least
// step that serves the largest view that looks, and changes only when that step does.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shownScale } from '../src/shared/cast-viewport'
import { CastViewer, type ViewerSink } from '../src/main/cast-viewer'
import type { BrowserInstance } from '../src/main/browser-instance'
import { DeviceBlockedError, PIXEL_SESSION_IDLE_MS, PixelInstance, shownSide, type CaptureWant, type PixelDevice } from '../src/main/pixel-instance'
import { parseUseUrl } from '../src/shared/use-url'

const display = { width: 1512, height: 982 }
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve()
  await new Promise((r) => setImmediate(r))
}

/** The desk's gate, open: a card behind it rests while nobody looks. */
const desk = {
  blocked: async () => null,
  inputRefusal: () => null,
  agentRefusal: () => null,
  mayDrive: () => true,
  cardControl: () => ({ switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' as const }),
  admit: () => null,
  enter: () => () => undefined
}

function mac(url = 'screen://main') {
  const wants: Array<CaptureWant | undefined> = []
  let due: (() => void) | null = null
  let refuse: (want?: CaptureWant) => Error | null = () => null
  const device: PixelDevice = {
    target: parseUseUrl(url)!,
    ...(url.startsWith('screen:') ? { remote: desk } : {}),
    pace: { idleMs: 1, watchedMs: 1, fastMs: 1, settleMs: 1 } as never,
    open: async () => display,
    capture: async (want?: CaptureWant) => {
      wants.push(want)
      const refused = refuse(want)
      if (refused) throw refused
      return { jpeg: Buffer.from(`frame ${wants.length}`).toString('base64') }
    }
  }
  const instance = new PixelInstance({ url, device, schedule: (fn, ms) => {
      if (ms >= PIXEL_SESSION_IDLE_MS) return () => undefined // its rest, not its next look
      due = fn
      return () => void (due = due === fn ? null : due)
    } })
  const view = (scale?: number, box = { width: 368, height: 638 }) => {
    const sent: Array<Record<string, unknown>> = []
    let frames = 0
    const sink: ViewerSink = { sendControl: (m) => void sent.push(m as Record<string, unknown>), frameReady: () => true, sendFrame: () => void (frames += 1), onceReady: () => undefined, close: () => undefined }
    const viewer = new CastViewer(sink, () => undefined, 'card')
    const offer = (next?: number): void => viewer.handleMessage({ t: 'viewport-offer', ...box, mobile: false, ...(next === undefined ? {} : { scale: next }) })
    if (scale !== undefined) offer(scale)
    viewer.attach(instance as unknown as BrowserInstance)
    return { viewer, offer, sent, frames: () => frames }
  }
  return {
    device,
    instance,
    view,
    wants,
    refusing: (how: typeof refuse) => void (refuse = how),
    async next(): Promise<CaptureWant | undefined | null> {
      const before = wants.length
      const fn = due
      due = null
      fn?.()
      await settle()
      return wants.length === before ? null : wants[wants.length - 1]
    }
  }
}

afterEach(() => vi.useRealTimers())

describe('what a view says', () => {
  it('is a number in bounds, or nothing', () => {
    expect([1, 3, 6.5, 40, 0.1].map((scale) => shownScale({ scale }))).toEqual([1, 3, 6.5, 8, 0.5])
    for (const raw of [{}, { scale: '3' }, { scale: Number.NaN }, { scale: -1 }, { scale: 0 }, null]) expect(shownScale(raw)).toBeNull()
  })

  it('is the long side of the picture in its box, in its own pixels', () => {
    expect(shownSide(display, { width: 368, height: 638, mobile: false, scale: 3 })).toBeCloseTo(1104)
    expect(shownSide(display, { width: 760, height: 330, mobile: false, scale: 3 })).toBeCloseTo((1512 * 330 * 3) / 982)
    expect(shownSide(display, { width: 368, height: 638, mobile: false })).toBeNull()
  })
})

describe('the size a screen is captured at', () => {
  it('is a phone\'s own from the very first picture, and grows with its zoom up to what it always was', async () => {
    const m = mac()
    const phone = m.view(3)
    expect(await m.next()).toEqual({ maxSide: 1280 })
    m.instance.preferSourceQuality(phone.viewer.id, 90)
    expect(await m.next()).toEqual({ quality: 90, maxSide: 1280 })
    for (const [zoom, maxSide] of [[1.3, 1600], [1.6, 1920], [2, 2560], [2.6, 2560], [1, 1280]]) {
      phone.offer(3 * zoom)
      expect(await m.next(), `at ${zoom}`).toEqual({ quality: 90, maxSide })
    }
    // A JPEG viewer is never sent more than it was.
    m.instance.preferSourceQuality(phone.viewer.id, null)
    phone.offer(8)
    expect(await m.next()).toBeUndefined()
    phone.viewer.close()
  })

  it('asks for the same capture through a pinch in and out that ends on its step, and is no new viewport', async () => {
    const m = mac()
    const phone = m.view(3)
    const first = await m.next()
    await new Promise((r) => setTimeout(r, 260)) // the box itself settles (VIEWPORT_DEBOUNCE_MS)
    const { revision } = m.instance.viewportState
    for (const scale of [3.4, 3]) {
      phone.offer(scale)
      expect(await m.next()).toEqual(first)
    }
    phone.offer(6)
    await new Promise((r) => setTimeout(r, 260))
    expect(m.instance.viewportState.revision).toBe(revision)
    expect(m.instance.viewportState.scale).toBeUndefined()
    phone.viewer.close()
  })

  it('is the largest any of two shows, whichever spoke last; the larger one gone or out of sight, the other\'s', async () => {
    const m = mac()
    const phone = m.view(3)
    const second = m.view(2, { width: 900, height: 600 })
    for (let i = 0; i < 6; i += 1) {
      ;[phone, second][i % 2].offer([3, 2][i % 2])
      expect(await m.next()).toBeUndefined() // 1848 of the desk's pixels: the 1920 it always was
    }
    second.viewer.handleMessage({ t: 'visibility', hidden: true })
    expect(await m.next()).toEqual({ maxSide: 1280 })
    second.viewer.handleMessage({ t: 'visibility', hidden: false })
    expect(await m.next()).toBeUndefined()
    second.viewer.close()
    expect(await m.next()).toEqual({ maxSide: 1280 })
    phone.viewer.close()
  })

  it('stays as it was for a view that says nothing, and for a phone\'s own screen', async () => {
    const m = mac()
    const old = m.view()
    old.offer()
    expect(await m.next()).toBeUndefined()
    m.instance.preferSourceQuality(old.viewer.id, 90)
    expect(await m.next()).toEqual({ quality: 90, maxSide: 2560 })
    const phone = m.view(3)
    expect(await m.next()).toEqual({ quality: 90, maxSide: 2560 })
    old.viewer.close()
    phone.viewer.close()
    const adb = mac('adb://default')
    adb.view(3)
    expect(await adb.next()).toBeUndefined()
  })
})

describe('the first picture', () => {
  it('waits for the view to say its size, says a screen on its way meanwhile, and gives up after a second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const m = mac()
    await m.instance.start()
    const slow = m.view()
    expect(await m.next()).toBeNull()
    expect(slow.sent.some((s) => s.t === 'status' && s.state === 'connecting')).toBe(true)
    expect(slow.sent.filter((s) => s.t === 'status').map((s) => s.state)).not.toContain('resting')
    slow.offer(3)
    expect(await m.next()).toEqual({ maxSide: 1280 })
    expect(slow.frames()).toBe(1)
    slow.viewer.close()

    const mute = mac()
    const silent = mute.view()
    expect(await mute.next()).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(await mute.next()).toBeUndefined()
    expect(silent.frames()).toBe(1)
    silent.viewer.close()
  })
})

describe('an agent that looks', () => {
  it('reads the screen at the size it always did, and the viewers are sent nothing of it', async () => {
    const m = mac()
    const phone = m.view(3)
    await m.next()
    const [frames, taken] = [phone.frames(), m.wants.length]
    expect(await m.instance.look()).toBe(Buffer.from(`frame ${taken + 1}`).toString('base64'))
    expect(m.wants.at(-1)).toEqual({ maxSide: 1920 })
    expect(phone.frames()).toBe(frames)
    expect(await m.next()).toEqual({ maxSide: 1280 })
    phone.viewer.close()
  })

  it('whose own capture fails is given the viewers\' picture, and they are told nothing', async () => {
    const m = mac()
    const phone = m.view(3)
    await m.next()
    const held = await m.instance.snapshot()
    m.refusing((want) => (want?.maxSide === 1920 ? new Error('the device did not answer in time') : null))
    phone.sent.length = 0
    expect(await m.instance.look()).toBe(held)
    expect(m.wants.at(-1)).toEqual({ maxSide: 1920 })
    expect(m.instance.status.state).toBe('live')
    expect(phone.sent.filter((s) => s.t === 'status')).toEqual([])
    expect(await m.next()).toEqual({ maxSide: 1280 }) // their stream goes on
    expect(m.instance.status.state).toBe('live')
    phone.viewer.close()
  })

  it('at a Mac that has just been locked is given no picture from before', async () => {
    const m = mac()
    const phone = m.view(3)
    await m.next()
    m.refusing(() => new DeviceBlockedError({ id: 'locked', platform: 'darwin', then: null, detail: null, lastSeenAt: null, until: null, waiting: false, build: { settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' } } as never))
    expect(await m.instance.look()).toBeNull()
    expect(m.instance.status.remote?.id).toBe('locked')
    phone.viewer.close()
  })
})

describe('a small first picture of a screen', () => {
  it('is taken in turn, before the size is known, for the one that asked and nobody else', async () => {
    const m = mac()
    const order: string[] = []
    m.device.preview = async () => (order.push('small'), { jpeg: 'c21hbGw=' })
    const other = m.view(3)
    await m.next()
    const [frames, wants] = [other.frames(), m.wants.length]
    const taken = m.instance.preview()
    const second = m.instance.preview()
    expect((await taken)?.jpeg).toBe('c21hbGw=')
    expect((await taken)?.meta).toMatchObject({ deviceWidth: display.width, deviceHeight: display.height })
    await second
    expect(order).toEqual(['small', 'small'])
    expect(other.frames()).toBe(frames)
    expect(m.wants).toHaveLength(wants)
    expect(await m.next()).not.toBeNull() // and the viewers' pictures go on
    await m.instance.stop()
  })

  it('is none where the screen cannot be read, and where the device gives none', async () => {
    const m = mac()
    expect(await m.instance.preview()).toBeNull()
    m.device.preview = async () => { throw new Error('locked') }
    expect(await m.instance.preview()).toBeNull()
    await m.instance.stop()
    expect(await m.instance.preview()).toBeNull()
  })
})
