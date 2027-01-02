// THE SIZE OF A VIEW'S FIRST PICTURE. Every size a page takes on a line of H.264 is a key frame, the dearest
// picture there is, and nothing goes after it until it is acknowledged. Of the ten views across the relay since a
// phone's page may be 2x there, seven opened with three key frames, one with four, one with two and one with one
// (cast-stats, 2026-12-28 to 2027-01-02). Two causes are held here:
//
//   - the viewer was told the scale a viewer of JPEGs may ask until its video had started, so it asked for the
//     page plain first and sharp a moment later: a page the same phone had left sharp went plain and sharp again;
//   - the view said how large it shows the page only once its line was open, a round trip after the machine had
//     made a first picture at the size the page was left at.
//
// The real viewer, sender, bridged session and viewport coordinator; the phone is the Go view's own rules
// (native/app/cast.go · offer, scale, rescale, askAtDial), over a line with a rate and a delay each way.
import http from 'node:http'
import { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserInstance } from '../src/main/browser-instance'
import { BrowserViewportCoordinator } from '../src/main/browser-viewport'
import type { CastEncoderHost, CastEncoderSession } from '../src/main/cast-encoder'
import { CastViewer, type ViewerSink } from '../src/main/cast-viewer'
import { BridgeSession } from '../src/main/socket-bridge-session'
import type { LoopbackSocket } from '../src/main/ws-client'
import { dialledOffer, type ViewportMetrics } from '../src/shared/cast-viewport'

vi.mock('../src/main/cast-tuning', async (load) => {
  const real = await load<typeof import('../src/main/cast-tuning')>()
  return { ...real, castTuning: () => real.CAST_TUNING_DEFAULTS }
})
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** A 3x phone's view of a page: its box in points, and its window's pixels to a point. */
const PHONE = { cols: 368, rows: 638, pixels: 3 }
/** The width of the picture it keeps: the relay carries a phone's page at 2x (cast-video-sharp.test.ts). */
const KEPT = PHONE.cols * 2
/** A key frame's KB by its picture's width (a page of text: 36 KB at 368 is this Mac's encoder, 2026-12-27). */
const keyKB = (width: number): number => (width <= 400 ? 36 : width <= 800 ? 60 : 120)
const nothing = (): void => undefined
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function jpegOf(w: number, h: number, kb: number): string {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xd9])
  return Buffer.concat([head, Buffer.alloc(kb * 1024 - head.length, 7)]).toString('base64')
}

interface Run {
  /** The page's viewport as its last viewer left it. */
  readonly left: ViewportMetrics
  readonly kbps: number
  readonly rtt: number
  /** How long this Mac takes to say its encoder can do it: 40 ms, 800 on the first of a run of the app. */
  readonly supportedMs: number
  /** The view as it is now: it says its size as it dials, and asks for its window's own scale until it is told. */
  readonly now: boolean
}

interface Seen {
  /** Each key frame sent: when, and how wide its picture. */
  readonly keys: { at: number; w: number }[]
  /** When the phone shows the first picture at the size it keeps. */
  kept: number
  /** KB on the line before that one. */
  before: number
}

async function watch(run: Run): Promise<Seen> {
  const began = Date.now()
  const at = (): number => Date.now() - began
  const seen: Seen = { keys: [], kept: 0, before: 0 }

  // The page: one viewport for all its viewers, and no picture while it changes (headless-chrome.ts · emitFrame).
  const listeners = new Set<(jpeg: string, meta: object) => void>()
  const paint = (): void => {
    const state = coordinator.state
    if (state.transitioning) return
    const scale = state.scale ?? 1
    const jpeg = jpegOf(state.width * scale, state.height * scale, 40)
    for (const listener of listeners) listener(jpeg, { deviceWidth: state.width, deviceHeight: state.height, revision: state.revision })
  }
  const coordinator = new BrowserViewportCoordinator(run.left, async () => {
    await sleep(80)
    setTimeout(paint, 40)
  })
  const instance = {
    frameListeners: listeners, scaleCeiling: 3,
    get viewport() { return coordinator.state },
    get viewportState() { return coordinator.state },
    registerViewportViewer: (id: string) => coordinator.registerViewer(id),
    unregisterViewportViewer: (id: string) => coordinator.unregisterViewer(id),
    offerViewport: (id: string, metrics: ViewportMetrics) => coordinator.offer(id, metrics),
    claimViewport: (id: string, metrics: ViewportMetrics) => coordinator.claim(id, metrics),
    releaseViewport: (id: string) => coordinator.release(id),
    onViewportState: (listener: (state: unknown) => void) => coordinator.onState(listener),
    dispatchInput: nothing, preferSourceQuality: nothing
  } as unknown as BrowserInstance

  // The encoder: a picture of another size sets it up again, and its first is a key frame, asked for or not.
  let made = 0
  let lastWidth = 0
  const encoding: CastEncoderSession = {
    encode: (_jpeg, asked, _stamp, size) => {
      const key = asked || (size?.width ?? 0) !== lastWidth
      lastWidth = size?.width ?? 0
      const data = 'K'.repeat(Math.ceil(((key ? keyKB(lastWidth) : 4) * 1024 * 4) / 3))
      return new Promise((resolve) => setTimeout(() => resolve({ data, key }), made++ === 0 ? 45 : 20))
    },
    rate: nothing, close: nothing
  }
  const encoder: CastEncoderHost = { supported: async () => (await sleep(run.supportedMs), true), open: () => encoding }

  const session = new BridgeSession('tok', Date.now, nothing, nothing)
  const cast = new CastViewer(
    {
      sendControl: (message) => {
        if (message.t === 'vframe' && message.key === true) seen.keys.push({ at: at(), w: message.w as number })
        session.fromSocket(JSON.stringify(message))
      },
      sendFrame: (frame) => session.fromSocket(JSON.stringify({ t: 'frame', seq: frame.seq, data: frame.base64, meta: frame.meta })),
      frameReady: () => true, onceReady: nothing, close: nothing
    },
    nothing, 'b', undefined,
    { relayed: true, ackPosts: true, video: true, encoder, report: nothing }
  )
  session.bind({ send: (text) => cast.handleMessage(JSON.parse(text)), close: nothing, pause: nothing, resume: nothing } as LoopbackSocket)

  // The phone. scaleMax 0: the machine has not said what it allows.
  const phone = { scaleMax: 0, askedScale: 0, w: 0, h: 0 }
  const up = (body: Parameters<BridgeSession['post']>[0]): void => void setTimeout(() => session.post(body), run.rtt / 2)
  const scale = (): number => Math.max(1, Math.min(phone.scaleMax === 0 ? (run.now ? PHONE.pixels : 1) : phone.scaleMax, PHONE.pixels))
  const offer = (): void => {
    phone.askedScale = scale()
    up({ m: [JSON.stringify({ t: 'viewport-offer', width: PHONE.cols, height: PHONE.rows, mobile: false, ...(phone.askedScale > 1 ? { scale: phone.askedScale } : {}) })] })
  }
  const hear = (event: string, data: string): void => {
    if (event === 'id') {
      offer()
      up({ m: ['{"t":"codecs","h264":true}'] })
    } else if (event === 'c') {
      const message = JSON.parse((JSON.parse(data) as [number, string])[1]) as Record<string, unknown>
      if (message.t === 'ready') {
        Object.assign(phone, { w: message.w, h: message.h, scaleMax: message.scaleMax })
        if (PHONE.cols !== phone.w || PHONE.rows !== phone.h || scale() > 1 || (run.now && scale() !== phone.askedScale)) offer()
      } else if (message.t === 'video') {
        if (typeof message.scaleMax === 'number') phone.scaleMax = message.scaleMax
        if (phone.askedScale !== 0 && scale() !== phone.askedScale) offer()
      }
    } else if (event === 'f') {
      up({ a: (JSON.parse(JSON.parse(data)) as { seq: number }).seq })
    } else if (event === 'v') {
      const chunk = JSON.parse(JSON.parse(data)) as { n: number; w: number }
      up({ v: chunk.n })
      if (seen.kept === 0 && chunk.w === KEPT) seen.kept = at() + 25
    }
  }

  // The line down: so many KB a second, then half a round trip.
  let free = 0
  let down = 0
  let keptSent = false
  const response = new http.ServerResponse(new http.IncomingMessage(new Socket()))
  const written = (text: string): boolean => {
    const bytes = text.length > 2000 ? text.length * 0.76 : text.length // gzip takes base64's third back
    if (!keptSent && text.startsWith('event: v') && text.includes(`\\"w\\":${KEPT},`)) {
      keptSent = true
      seen.before = Math.round(down / 1024)
    }
    down += bytes
    free = Math.max(at(), free) + (bytes / 1024 / run.kbps) * 1000
    const event = /event: (\S+)\ndata: (.*)\n\n/s.exec(text)
    if (event) setTimeout(() => hear(event[1], event[2]), free - at() + run.rtt / 2)
    return true
  }
  Object.assign(response, { writeHead: () => response, end: () => response, write: written })

  await vi.advanceTimersByTimeAsync(run.rtt / 2) // the dial crosses the line first
  session.attach(response)
  session.opened()
  // What browser-cast.ts does with the address a view dialled, before the page is there to attach to.
  if (run.now) cast.handleMessage(dialledOffer(new URLSearchParams(`w=1280&h=800&h264=1&vw=${PHONE.cols}&vh=${PHONE.rows}&vs=${PHONE.pixels}`)))
  cast.attach(instance)
  const painting = setInterval(paint, 750)
  setTimeout(paint, 60)
  let settled = 0
  while (at() < 60_000) {
    await vi.advanceTimersByTimeAsync(20)
    if (seen.kept > 0 && settled === 0) settled = at()
    if (settled > 0 && at() - settled > 3000) break
  }
  clearInterval(painting)
  cast.close()
  vi.clearAllTimers()
  return seen
}

const SHARP: ViewportMetrics = { width: PHONE.cols, height: PHONE.rows, mobile: false, scale: 2 }
const PLAIN: ViewportMetrics = { width: PHONE.cols, height: PHONE.rows, mobile: false }
const DESK: ViewportMetrics = { width: 1280, height: 826, mobile: false }
/** Two lines of the owner's own record: 20 KB/s at 600 ms, and 11 KB/s at 1.9 s (cast-stats, 2026-12-31). */
const SLOW = { kbps: 20, rtt: 600 }
const BAD = { kbps: 11, rtt: 1900 }

describe("the size of a view's first picture", () => {
  it('a page the same phone left sharp opens with one key frame, however long this Mac takes to say it can encode', async () => {
    // A phone from before this too: it asks at 1 until it is told, and is told the video's scale at once.
    for (const now of [false, true]) {
      for (const supportedMs of [40, 800]) {
        const seen = await watch({ left: SHARP, ...SLOW, supportedMs, now })
        expect(seen.keys.map((key) => key.w), `the view ${now ? 'as it is' : 'from before'}, the encoder's answer after ${supportedMs} ms`).toEqual([KEPT])
      }
    }
  })

  it('a view that says its size as it dials has its first picture at that size, wherever the page was left', async () => {
    for (const left of [PLAIN, DESK]) {
      for (const line of [SLOW, BAD]) {
        const said = await watch({ left, ...line, supportedMs: 40, now: true })
        expect(said.keys.map((key) => key.w), `left at ${left.width} wide, ${line.kbps} KB/s`).toEqual([KEPT])
        // Nothing of the size it was left at is on the line before the picture kept.
        expect(said.before).toBeLessThan(4)
        // The same view saying it once its line is open: a key frame of the old size first, and its own behind it.
        const late = await watch({ left, ...line, supportedMs: 40, now: false })
        expect(late.keys.map((key) => key.w)).toEqual([left.width, KEPT])
        expect(late.kept - said.kept, `left at ${left.width} wide, ${line.kbps} KB/s: sooner by`).toBeGreaterThan(line.rtt)
      }
    }
  })
})

/** A viewer on its own, with what it is sent and what it asks of its page. */
function viewer(options: { video: boolean; supported?: boolean; screen?: boolean }) {
  const said: Record<string, unknown>[] = []
  const offered: ViewportMetrics[] = []
  const listeners = new Set<unknown>()
  const state = { width: 368, height: 638, mobile: false, revision: 1, ownerId: null, viewerCount: 0, agentHeld: false, transitioning: false }
  const instance = {
    frameListeners: listeners, viewport: state, viewportState: state,
    ...(options.screen ? { sizedByViewers: true } : { scaleCeiling: 3 }),
    registerViewportViewer: nothing, unregisterViewportViewer: nothing, releaseViewport: nothing, claimViewport: () => true,
    offerViewport: (_id: string, metrics: ViewportMetrics) => void offered.push(metrics),
    onViewportState: () => nothing, dispatchInput: nothing, preferSourceQuality: nothing
  } as unknown as BrowserInstance
  const sink: ViewerSink = { sendControl: (message) => void said.push(message), sendFrame: nothing, frameReady: () => true, onceReady: nothing, close: nothing }
  const encoding: CastEncoderSession = { encode: async () => ({ data: 'AAAA', key: true }), rate: nothing, close: nothing }
  const encoder: CastEncoderHost = { supported: async () => options.supported !== false, open: () => encoding }
  const cast = new CastViewer(sink, nothing, 'b', undefined, { relayed: true, ackPosts: true, video: options.video, encoder, report: nothing })
  return { cast, instance, said, offered, listeners }
}

const PAGE_OFFER = { t: 'viewport-offer', width: 368, height: 638, mobile: false, scale: 3 }

describe('how sharp a viewer across the relay is told it may ask', () => {
  it("is the video's from its first word for one that dialled for H.264, and the JPEG's for one that did not", async () => {
    for (const [video, most] of [[true, 2], [false, 1]] as const) {
      const { cast, instance, said, offered } = viewer({ video })
      cast.attach(instance)
      expect(said.find((message) => message.t === 'ready')).toMatchObject({ scaleMax: most })
      // Every ask is held to the same on arrival, before the video has started.
      cast.handleMessage(PAGE_OFFER)
      expect(offered.at(-1)).toEqual({ width: 368, height: 638, mobile: false, ...(most > 1 ? { scale: most } : {}) })
      cast.close()
    }
  })

  it("is the JPEG's again, said so, when this Mac will not encode for it", async () => {
    const { cast, instance, said, offered } = viewer({ video: true, supported: false })
    cast.attach(instance)
    expect(said.find((message) => message.t === 'ready')).toMatchObject({ scaleMax: 2 })
    await vi.advanceTimersByTimeAsync(10)
    expect(said.filter((message) => message.t === 'video')).toEqual([{ t: 'video', codec: null, scaleMax: 1 }])
    cast.handleMessage(PAGE_OFFER)
    expect(offered.at(-1)).toEqual({ width: 368, height: 638, mobile: false })
    cast.close()
  })
})

describe('the offer a view says in the address it dials', () => {
  const dialled = (query: string): unknown => dialledOffer(new URLSearchParams(query))

  it('is its box, and its scale when it says one', () => {
    expect(dialled('w=1280&h=800&h264=1&vw=368&vh=638&vs=3')).toEqual(PAGE_OFFER)
    expect(dialled('vw=1200&vh=700')).toEqual({ t: 'viewport-offer', width: 1200, height: 700, mobile: false })
    expect(dialled('vw=368&vh=638&vs=2.5')).toMatchObject({ scale: 2.5 })
  })

  it('is none for a view that says no box, or no size a box can have: w and h are not it', () => {
    for (const query of ['w=1280&h=800&h264=1', 'vw=368', 'vh=638', 'vw=&vh=', 'vw=abc&vh=638', 'vw=-368&vh=638', 'vw=0&vh=0', 'vw=NaN&vh=Infinity']) {
      expect(dialled(query), query).toBeNull()
    }
  })

  it("reaches a page as the viewer attaches: its first picture is made after it, and it counts as the viewer's ask", async () => {
    const { cast, instance, offered } = viewer({ video: true })
    cast.handleMessage(dialled('vw=368&vh=638&vs=3')) // the page is not up yet
    expect(offered).toEqual([])
    cast.attach(instance)
    expect(offered).toEqual([{ width: 368, height: 638, mobile: false, scale: 2 }])
    cast.close()
  })

  it('a size no viewport may have is held to one that may, as an offer on the open line is', async () => {
    const { cast, instance, offered } = viewer({ video: false })
    cast.handleMessage(dialled('vw=1e9&vh=1e9&vs=1e9'))
    cast.attach(instance)
    expect(offered).toEqual([{ width: 2048, height: 2048, mobile: false }])
    cast.close()
  })

  it("a screen's first picture is made for it at once: the wait for its viewer's size is over before it began", async () => {
    const waits = viewer({ video: true, screen: true })
    waits.cast.attach(waits.instance)
    expect(waits.listeners.size).toBe(0) // a view from before this: its size comes once its line is open
    waits.cast.close()

    const { cast, instance, offered, listeners } = viewer({ video: true, screen: true })
    cast.handleMessage(dialled('vw=368&vh=638&vs=3'))
    cast.attach(instance)
    expect(offered).toEqual([{ width: 368, height: 638, mobile: false, scale: 3 }])
    expect(listeners.size).toBe(1)
    cast.close()
  })
})
