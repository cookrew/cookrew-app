// The first picture a viewer sees, through the real viewer, sender and bridged session, over a line that carries so
// many KB a second. A viewer that takes H.264 was sent a JPEG before its key frame: 31 s of a screen on 20 KB/s.
import http from 'node:http'
import { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserInstance } from '../src/main/browser-instance'
import type { CastEncoderHost, CastEncoderSession } from '../src/main/cast-encoder'
import { CAST_TUNING_DEFAULTS } from '../src/main/cast-tuning'
import { CastViewer, KEY_WAIT_MS } from '../src/main/cast-viewer'
import { BridgeSession } from '../src/main/socket-bridge-session'
import type { LoopbackSocket } from '../src/main/ws-client'

vi.mock('../src/main/cast-tuning', async (load) => {
  const real = await load<typeof import('../src/main/cast-tuning')>()
  return { ...real, castTuning: () => real.CAST_TUNING_DEFAULTS }
})
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A page or a computer's screen, and what its pictures weigh in KB (rendered text through this Mac's encoders, 2026-12-27). */
interface Scene {
  readonly screen: boolean
  readonly w: number
  readonly h: number
  /** Its JPEG for a JPEG viewer, and as the encoder's source. */
  readonly jpeg: number
  readonly source: number
  readonly key: number
}
const SCREEN: Scene = { screen: true, w: 1280, h: 826, jpeg: 446, source: 589, key: 157 }
const PAGE: Scene = { screen: false, w: 368, h: 638, jpeg: 56, source: 86, key: 36 }

interface Viewer {
  /** It says it takes H.264 as it dials, only once its line is open, or not at all. */
  readonly says: 'dialling' | 'open' | 'never'
  /** How long the first key frame takes to make; null: no encoder is free. */
  readonly encodeMs?: number | null
  /** It has no picture of this screen to show meanwhile, and says so as it dials. */
  readonly bare?: boolean
}

/** A screen's small first picture (screen-device.ts · preview): its size, and how long the machine takes over it. */
const SMALL = { w: 360, h: 232, kb: 16, ms: 60 }

interface Seen {
  /** When something is seen first, and what; when the first H.264 picture is (0: never); ms. */
  first: number
  what: 'jpeg' | 'small' | 'video' | ''
  video: number
  jpegs: number
}

const RTT = 600
const DRAW_MS = 25

function jpegOf(w: number, h: number, kb: number): string {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xd9])
  return Buffer.concat([head, Buffer.alloc(kb * 1024 - head.length, 7)]).toString('base64')
}

function encoderOf(scene: Scene, viewer: Viewer): CastEncoderHost {
  let made = 0
  const session: CastEncoderSession = {
    encode: (_jpeg, key) => {
      const data = 'K'.repeat(Math.ceil(((key ? scene.key : 4) * 1024 * 4) / 3))
      return new Promise((resolve) => setTimeout(() => resolve({ data, key }), made++ === 0 ? (viewer.encodeMs ?? 45) : 20))
    },
    rate: () => undefined,
    close: () => undefined
  }
  return { supported: async () => true, open: () => (viewer.encodeMs === null ? null : session) }
}

async function watch(scene: Scene, kbps: number, viewer: Viewer): Promise<Seen> {
  const began = Date.now()
  const at = (): number => Date.now() - began
  const seen: Seen = { first: 0, what: '', video: 0, jpegs: 0 }
  const shown = (what: 'jpeg' | 'small' | 'video'): void => {
    if (seen.first === 0) Object.assign(seen, { first: at(), what })
    if (what === 'video' && seen.video === 0) seen.video = at()
  }

  // The machine: something that paints, its viewer, and the session its line hangs on.
  let quality: number | null = null
  const listeners = new Set<(jpeg: string, meta: object) => void>()
  const state = { width: 1280, height: 826, mobile: false, revision: 1, ownerId: null, viewerCount: 1, agentHeld: false, transitioning: false }
  const nothing = (): void => undefined
  const instance = {
    frameListeners: listeners, viewport: state, viewportState: state, ...(scene.screen ? { sizedByViewers: true } : { scaleCeiling: 2 }),
    registerViewportViewer: nothing, unregisterViewportViewer: nothing, offerViewport: nothing, claimViewport: () => true,
    releaseViewport: nothing, onViewportState: () => nothing, dispatchInput: nothing,
    preferSourceQuality: (_id: string, asked: number | null) => void (quality = asked),
    // A page gives none: its viewer has a still.
    ...(scene.screen ? { preview: () => new Promise((resolve) => setTimeout(() => resolve({ jpeg: jpegOf(SMALL.w, SMALL.h, SMALL.kb), meta: { deviceWidth: state.width, deviceHeight: state.height, revision: 1 } }), SMALL.ms)) } : {})
  } as unknown as BrowserInstance
  const paint = (): void => {
    const jpeg = jpegOf(scene.w, scene.h, quality === null ? scene.jpeg : scene.source)
    for (const listener of listeners) listener(jpeg, { deviceWidth: state.width, deviceHeight: state.height, revision: 1 })
  }
  const session = new BridgeSession('tok', Date.now, nothing, nothing)
  const cast = new CastViewer(
    {
      sendControl: (message) => session.fromSocket(JSON.stringify(message)),
      sendFrame: (frame) => session.fromSocket(JSON.stringify({ t: 'frame', seq: frame.seq, data: frame.base64, meta: frame.meta })),
      frameReady: () => true, onceReady: nothing, close: nothing
    },
    nothing, 'b', undefined,
    { relayed: true, ackPosts: true, video: viewer.says === 'dialling', preview: viewer.bare === true, encoder: encoderOf(scene, viewer), report: nothing }
  )
  session.bind({ send: (text) => cast.handleMessage(JSON.parse(text)), close: nothing, pause: nothing, resume: nothing } as LoopbackSocket)

  // The line down, one byte after another, and the view at its end.
  const up = (body: Parameters<BridgeSession['post']>[0]): void => void setTimeout(() => session.post(body), RTT / 2)
  const hear = (event: string, data: string): void => {
    if (event === 'id') {
      up({ m: [JSON.stringify({ t: 'viewport-offer', width: 368, height: 250, mobile: false, scale: 3 })] })
      if (viewer.says !== 'never') up({ m: ['{"t":"codecs","h264":true}'] })
    } else if (event === 'f') {
      const frame = JSON.parse(JSON.parse(data)) as { seq: number; data: string }
      const small = frame.data.length < 100_000 && scene.screen
      if (!small) seen.jpegs += 1
      up({ a: frame.seq })
      setTimeout(() => shown(small ? 'small' : 'jpeg'), DRAW_MS)
    } else if (event === 'v') {
      up({ v: (JSON.parse(JSON.parse(data)) as { n: number }).n })
      setTimeout(() => shown('video'), DRAW_MS)
    }
  }
  let free = 0
  const request = new http.IncomingMessage(new Socket())
  const response = new http.ServerResponse(request)
  const written = (text: string): boolean => {
    const bytes = text.length > 2000 ? text.length * 0.76 : text.length // gzip takes base64's third back
    free = Math.max(at(), free) + (bytes / 1024 / kbps) * 1000
    const event = /event: (\S+)\ndata: (.*)\n\n/s.exec(text)
    if (event) setTimeout(() => hear(event[1], event[2]), free - at() + RTT / 2)
    return true
  }
  Object.assign(response, { writeHead: () => response, end: () => response, write: written })
  session.attach(response)
  session.opened()
  cast.attach(instance)
  const painting = setInterval(paint, 750)
  setTimeout(paint, scene.screen ? RTT + 60 : 60)
  const over = (): boolean => (viewer.says === 'never' || viewer.encodeMs === null ? seen.first > 0 : seen.video > 0)
  while (!over() && at() < 60_000) await vi.advanceTimersByTimeAsync(20)
  clearInterval(painting)
  cast.close()
  vi.clearAllTimers()
  return seen
}

describe('the first picture of a viewer that takes H.264', () => {
  it('is the key frame, with no JPEG on the line before it', async () => {
    for (const [scene, kbps, within] of [[SCREEN, 20, 10_000], [SCREEN, 130, 2500], [PAGE, 20, 2600], [PAGE, 130, 900]] as const) {
      const seen = await watch(scene, kbps, { says: 'dialling' })
      expect(seen).toMatchObject({ what: 'video', jpegs: 0 })
      expect(seen.first).toBeLessThan(within)
    }
  })

  it('of a screen it has no picture of is a small one, and the key frame comes hardly later for it', async () => {
    for (const [kbps, within, later] of [[20, 2000, 900], [130, 1300, 200], [1000, 1100, 100]] as const) {
      const without = await watch(SCREEN, kbps, { says: 'dialling' })
      const seen = await watch(SCREEN, kbps, { says: 'dialling', bare: true })
      expect(seen).toMatchObject({ what: 'small', jpegs: 0 })
      expect(seen.first).toBeLessThan(within)
      expect(seen.video - without.video).toBeLessThan(later)
    }
    // A page has its still; a viewer of JPEGs is sent the picture itself.
    expect(await watch(PAGE, 20, { says: 'dialling', bare: true })).toMatchObject({ what: 'video', jpegs: 0 })
    expect((await watch(SCREEN, 1000, { says: 'never', bare: true })).what).toBe('jpeg')
  })

  it('said once the line is open: a page may have sent one JPEG, and sends no second', async () => {
    expect((await watch(PAGE, 20, { says: 'open' })).jpegs).toBe(1)
    expect(await watch(SCREEN, 20, { says: 'open' })).toMatchObject({ what: 'video', jpegs: 0 })
  })

  it('is a JPEG after all when the key frame is long in the making, or no encoder is free', async () => {
    const late = await watch(PAGE, 1000, { says: 'dialling', encodeMs: 4000 })
    expect(late.what).toBe('jpeg')
    expect(late.first).toBeGreaterThan(KEY_WAIT_MS)
    expect(late.first).toBeLessThan(KEY_WAIT_MS + 700)
    expect(late.video).toBeGreaterThan(4000)
    const none = await watch(PAGE, 1000, { says: 'dialling', encodeMs: null })
    expect(none.what).toBe('jpeg')
    expect(none.first).toBeLessThan(700)
  })

  it('a viewer that never says it takes H.264 waits for nothing', async () => {
    expect(CAST_TUNING_DEFAULTS.h264).toBe(true)
    const seen = await watch(PAGE, 1000, { says: 'never' })
    expect(seen).toMatchObject({ what: 'jpeg', video: 0 })
    expect(seen.first).toBeLessThan(600)
  })

  /** A viewer by itself: a line that is busy until it is freed, and an encoder that answers when it is told to. */
  function alone(says: 'dialling' | 'open') {
    const sent: string[] = []
    let ready = true
    let waiting: (() => void)[] = []
    let answer: (() => void) | null = null
    const listeners = new Set<(jpeg: string, meta: object) => void>()
    const nothing = (): void => undefined
    const state = { width: 1280, height: 826, mobile: false, revision: 1 }
    const instance = {
      frameListeners: listeners, viewport: state, viewportState: state, registerViewportViewer: nothing, unregisterViewportViewer: nothing,
      offerViewport: nothing, claimViewport: () => true, releaseViewport: nothing, onViewportState: () => nothing, dispatchInput: nothing, viewerHidden: nothing
    } as unknown as BrowserInstance
    const session: CastEncoderSession = { encode: (_jpeg, key) => new Promise((resolve) => (answer = () => resolve({ data: 'KKKK', key }))), close: nothing }
    const viewer = new CastViewer(
      {
        sendControl: (m) => void (m.t === 'vframe' && sent.push('video')), sendFrame: () => void sent.push('jpeg'),
        frameReady: () => ready, onceReady: (go) => void waiting.push(go), close: nothing
      },
      nothing, 'b', undefined, { video: says === 'dialling', encoder: { supported: async () => true, open: () => session }, report: nothing }
    )
    viewer.attach(instance)
    return {
      sent, viewer,
      paint: () => listeners.forEach((listen) => listen(jpegOf(1280, 826, 1), { deviceWidth: 1280, deviceHeight: 826, revision: 1 })),
      busy: () => void (ready = false),
      free: () => { ready = true; const go = waiting; waiting = []; go.forEach((next) => next()) },
      encoded: async () => { answer?.(); await vi.advanceTimersByTimeAsync(0) }
    }
  }

  it('a JPEG that waited for the line as the viewer said H.264 goes after the wait, though nothing else is painted', async () => {
    const a = alone('open')
    a.busy()
    a.paint()
    a.viewer.handleMessage({ t: 'codecs', h264: true })
    await vi.advanceTimersByTimeAsync(10)
    a.free()
    expect(a.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(KEY_WAIT_MS + 10) // the encoder says nothing at all
    expect(a.sent).toEqual(['jpeg'])
    a.viewer.close()
  })

  it('out of sight inside the wait and back: the key frame is waited for again, and no JPEG goes before it', async () => {
    const a = alone('dialling')
    await vi.advanceTimersByTimeAsync(10)
    a.paint()
    await vi.advanceTimersByTimeAsync(500)
    a.viewer.handleMessage({ t: 'visibility', hidden: true })
    await vi.advanceTimersByTimeAsync(KEY_WAIT_MS * 2)
    expect(a.sent).toEqual([])
    a.viewer.handleMessage({ t: 'visibility', hidden: false })
    a.paint()
    await vi.advanceTimersByTimeAsync(KEY_WAIT_MS - 100)
    expect(a.sent).toEqual([])
    await a.encoded()
    await vi.advanceTimersByTimeAsync(KEY_WAIT_MS)
    expect(a.sent[0]).toBe('video')
    expect(a.sent).not.toContain('jpeg')
    a.viewer.close()
  })

  it('a small picture that cannot be sent is a rejection somebody hears', async () => {
    const unheard: unknown[] = []
    const hear = (why: unknown): void => void unheard.push(why)
    process.on('unhandledRejection', hear)
    const nothing = (): void => undefined
    const state = { width: 1280, height: 826, mobile: false, revision: 1 }
    let tried = 0
    const instance = {
      frameListeners: new Set(), viewport: state, viewportState: state, registerViewportViewer: nothing, unregisterViewportViewer: nothing,
      offerViewport: nothing, releaseViewport: nothing, onViewportState: () => nothing,
      preview: async () => ({ jpeg: jpegOf(SMALL.w, SMALL.h, 1), meta: { deviceWidth: 1280, deviceHeight: 826, revision: 1 } })
    } as unknown as BrowserInstance
    const viewer = new CastViewer(
      { sendControl: nothing, sendFrame: () => { tried += 1; throw new Error('the line is gone') }, frameReady: () => true, onceReady: nothing, close: nothing },
      nothing, 'b', undefined, { video: true, preview: true, encoder: { supported: async () => false, open: () => null }, report: nothing }
    )
    viewer.attach(instance)
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 20))
    process.off('unhandledRejection', hear)
    viewer.close()
    expect(tried).toBe(1)
    expect(unheard).toEqual([])
  })
})
