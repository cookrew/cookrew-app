// A WATCHED SCREEN'S PICTURES GO BY NAME (main/named-picture.ts): the real screen, card, viewers and encoder host over
// a stand-in for the app, which streams, proves and encodes as native/core/shell does and says what crossed to it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserInstance } from '../src/main/browser-instance'
import { createEncoderHost, shellBackend } from '../src/main/cast-encoder'
import type { CastStatsEntry } from '../src/main/cast-stats-log'
import { CastViewer } from '../src/main/cast-viewer'
import { NamedPictures, isPictureName, pictureName, readPictureName } from '../src/main/named-picture'
import { PixelInstance, type RemoteGate } from '../src/main/pixel-instance'
import { ScreenDevice, type ScreenDeps } from '../src/main/screen-device'
import { createScreenLeases, type LeasedScreen } from '../src/main/screen-lease'
import { createShellStreamer } from '../src/main/shell-stream'
import { parseUseUrl } from '../src/shared/use-url'

const tuning = vi.hoisted(() => ({ byName: true }))
vi.mock('../src/main/cast-tuning', async (load) => {
  const real = await load<typeof import('../src/main/cast-tuning')>()
  return { ...real, castTuning: () => ({ ...real.CAST_TUNING_DEFAULTS, screenByName: tuning.byName }) }
})
beforeEach(() => {
  vi.useFakeTimers()
  tuning.byName = true
})
afterEach(() => void vi.useRealTimers())

const JPEG_KB = 300
/** A JPEG as far as its size is read, and which picture it is. */
const jpegOf = (seq: number): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0x03, 0x20, 0x05, 0, 1, 1, 0x11, 0, 0xff, 0xd9]), Buffer.alloc(JPEG_KB * 1024, seq & 255), Buffer.from(String(seq))])

/** The app's end of `$shell:stream` and `$shell:h264`, for one screen that changes at every look. */
class StandIn {
  seq = 0
  still = false
  stream = 1
  alike = 40
  knowsNames = true
  gone: string | null = null
  /** Done once, between the ask for a picture by name and its answer. */
  meanwhile: (() => void) | null = null
  crossed = 0
  readonly asked: string[] = []
  readonly ask = async (channel: string, args: readonly unknown[]): Promise<unknown> => {
    const m = args[0] as Record<string, any>
    this.asked.push(`${channel.slice(7)} ${m.op}${m.named || m.stream ? ' by name' : ''}`)
    if (m.bytes instanceof Uint8Array) this.crossed += m.bytes.byteLength
    if (channel === '$shell:h264') {
      if (m.op === 'supported') return { supported: true }
      if (m.op !== 'encode') return { ok: true }
      if (m.stream && this.gone) return { data: null, gone: this.gone }
      this.crossed += 2000
      return { data: new Uint8Array(2000).fill(1), key: m.key, ...(m.stream ? { seq: this.seq } : {}) }
    }
    if (m.named && this.meanwhile) {
      this.meanwhile()
      this.meanwhile = null
    }
    if (m.op === 'prove') return { ok: this.alike >= 30, db: this.alike }
    if (!this.still || this.seq === 0) this.seq += 1
    if (m.since === this.seq) return { same: true, seq: this.seq }
    if (m.named && this.knowsNames) return { named: true, stream: this.stream, seq: this.seq, width: 1280, height: 800 }
    this.crossed += jpegOf(this.seq).byteLength
    return { jpeg: new Uint8Array(jpegOf(this.seq)), seq: this.seq, width: 1280, height: 800 }
  }
  since(mark: number): string[] {
    return this.asked.slice(mark)
  }
}

const open: RemoteGate = {
  blocked: async () => null, inputRefusal: () => null, agentRefusal: () => null, mayDrive: () => true, admit: () => null, enter: () => () => undefined,
  cardControl: () => ({ switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' })
}

function world() {
  const app = new StandIn()
  const said: string[] = []
  const names = new NamedPictures((line) => void said.push(line))
  const deps: ScreenDeps = {
    list: async () => ({ displays: [{ index: 1, id: 1, x: 0, y: 0, width: 1280, height: 800 }], windows: [] }),
    windowAlive: async () => null, capture: async () => undefined, read: async () => Buffer.from('raw'), remove: async () => undefined,
    encode: () => jpegOf(0), remote: open, hand: () => ({ send: async () => undefined }) as never, tmp: '/tmp',
    stream: createShellStreamer(app.ask), names
  }
  const instance = new PixelInstance({ url: 'screen://1', device: new ScreenDevice(parseUseUrl('screen://1')!, deps) })
  const encoder = createEncoderHost(shellBackend(app.ask, names))
  const reports: CastStatsEntry[] = []
  const look = (h264: boolean) => {
    const got = { jpegs: 0, chunks: 0, names: 0, words: [] as unknown[] }
    let seq = 0
    const viewer: CastViewer = new CastViewer(
      {
        sendControl: (m) => {
          if (m.t === 'vframe') {
            got.chunks += 1
            viewer.handleMessage({ t: 'vack', n: m.n })
          } else got.words.push(m)
        },
        sendFrame: (f) => {
          seq = f.seq
          if (isPictureName(f.base64) || f.bytes.length === 0) got.names += 1
          else got.jpegs += 1
          viewer.handleMessage({ t: 'painted', seq })
        },
        frameReady: () => true, onceReady: () => undefined, close: () => undefined
      },
      () => undefined, 'card', undefined, { encoder, report: (entry) => void reports.push(entry) }
    )
    viewer.handleMessage({ t: 'viewport-offer', width: 400, height: 250, mobile: false, scale: 3 })
    if (h264) viewer.handleMessage({ t: 'codecs', h264: true })
    viewer.attach(instance as unknown as BrowserInstance)
    return { got, viewer }
  }
  const run = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const end = async (): Promise<void> => {
    await instance.stop()
    vi.clearAllTimers()
  }
  return { app, instance, names, said, reports, look, run, end }
}

const stats = { t: 'stats', line: 'relay', codec: 'h264', windowMs: 3000, frames: 9, painted: 9, kbps: 1, frameKB: 1, paintP50: 1, paintP95: 1, inputP50: 0, inputP95: 0, inputs: 0, dpr: 1, scale: 1 }

describe('a watched screen goes by name', () => {
  it('a name says its region, size and picture, and is no base64', () => {
    const name = { region: { x: -1728.5, y: 0, width: 1280, height: 800 }, maxSide: 1600, seq: 77 }
    expect(readPictureName(pictureName(name))).toEqual(name)
    expect(readPictureName(jpegOf(1).toString('base64'))).toBeNull()
    expect(readPictureName('screen:nonsense')).toBeNull()
  })

  it('once its only viewer is on H.264 and one picture came out the same both ways: no picture crosses to this process', async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    const mark = w.app.asked.length
    const [crossed, chunks] = [w.app.crossed, phone.got.chunks]
    await w.run(3000)
    const made = phone.got.chunks - chunks
    expect(made).toBeGreaterThan(20)
    expect(new Set(w.app.since(mark))).toEqual(new Set(['stream frame by name', 'h264 encode by name']))
    expect((w.app.crossed - crossed) / made).toBeLessThan(2100) // its chunk, and nothing else
    expect(w.app.asked.filter((a) => a === 'stream prove')).toHaveLength(1)
    phone.viewer.handleMessage(stats)
    expect(w.reports.at(-1)?.capture).toMatchObject({ byNameRefused: 0 })
    expect(w.reports.at(-1)?.capture?.named).toBeGreaterThan(20)
    expect(w.reports.at(-1)?.sent).toMatchObject({ width: 1280, height: 800 })

    // Another stream of the app's is proven anew; the switch in the tuning file brings today's way back at once.
    w.app.stream = 2
    await w.run(500)
    expect(w.app.asked.filter((a) => a === 'stream prove')).toHaveLength(2)
    tuning.byName = false
    const off = w.app.asked.length
    await w.run(1000)
    expect(w.app.since(off).slice(2).some((a) => a.includes('by name'))).toBe(false)
    expect(phone.got.names).toBe(0)
    await w.end()
  })

  it('a JPEG viewer beside it has JPEGs and never a name, and by name it goes on once that one left', async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    const page = w.look(false)
    await w.run(1500)
    expect(page.got.jpegs).toBeGreaterThan(5)
    expect(page.got.names).toBe(0)
    page.viewer.close()
    await w.run(300)
    const mark = w.app.asked.length
    await w.run(1000)
    expect(new Set(w.app.since(mark))).toEqual(new Set(['stream frame by name', 'h264 encode by name']))
    expect(phone.got.words).not.toContainEqual(expect.objectContaining({ t: 'video', codec: null }))
    await w.end()
  })

  it('an agent looks and has a JPEG, while the phone goes on by name', async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    const looked = w.instance.look()
    await w.run(200)
    const picture = await looked
    expect(picture).not.toBeNull()
    expect(isPictureName(picture as string)).toBe(false)
    const before = phone.got.chunks
    await w.run(1000)
    expect(phone.got.chunks).toBeGreaterThan(before + 5)
    expect(phone.got.jpegs).toBeLessThan(5)
    await w.end()
  })

  it('another computer that begins to watch over HTTP while a name is on its way is never answered with it', async () => {
    const w = world()
    w.look(true)
    await w.run(3000)
    const leases = createScreenLeases()
    const watch = (): string | null => {
      const look = leases.look(w.instance as unknown as LeasedScreen, 'card', { key: 'device:other', name: 'Another', here: false })
      return look.ok ? look.jpeg : null
    }
    w.app.meanwhile = () => void watch()
    const served: (string | null)[] = []
    for (let i = 0; i < 40; i++) {
      await w.run(10)
      if (w.app.meanwhile === null) served.push(watch())
    }
    expect(served.filter((p) => p !== null).length).toBeGreaterThan(10)
    expect(served.filter((p) => p !== null && isPictureName(p))).toEqual([])
    await w.end()
  })

  it("this Mac's own tile of the screen has the screen as it is now, and the phone is sent nothing for it", async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    w.app.still = true
    await w.run(2000)
    const [chunks, jpegs] = [phone.got.chunks, phone.got.jpegs]
    const asked = w.instance.snapshot()
    await w.run(300)
    expect(await asked).toBe(jpegOf(w.app.seq).toString('base64'))
    await w.run(2000)
    expect([phone.got.chunks, phone.got.jpegs]).toEqual([chunks, jpegs])
    expect(w.app.asked.at(-1)).toBe('stream frame by name')
    expect(w.app.asked.filter((a) => a === 'stream prove')).toHaveLength(1)
    await w.end()
  })

  it("once nobody watches, this Mac's own tile has no picture and none is taken for it", async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    phone.viewer.close()
    await w.run(5000)
    const mark = w.app.asked.length
    const asked = w.instance.snapshot()
    await w.run(300)
    expect(await asked).toBeNull()
    expect(w.app.since(mark)).toEqual([])
    await w.end()
  })

  it('a picture unlike its JPEG keeps the screen on JPEG, said once and counted, until somebody new looks', async () => {
    const w = world()
    w.app.alike = 4.2
    const phone = w.look(true)
    await w.run(4000)
    expect(w.app.asked).not.toContain('h264 encode by name')
    expect(w.app.asked.filter((a) => a === 'stream prove')).toHaveLength(1)
    expect(w.said).toEqual(['A watched screen goes as JPEG until its next viewer: by name its picture is 4.2 dB from its JPEG'])
    expect(phone.got.chunks).toBeGreaterThan(20)
    phone.viewer.handleMessage(stats)
    expect(w.reports.at(-1)?.capture).toMatchObject({ named: 0, byNameRefused: 1 })
    w.app.alike = 40
    phone.viewer.close()
    w.look(true)
    await w.run(3000)
    expect(w.app.asked.at(-1)).toContain('by name')
    await w.end()
  })

  it('names the encoder finds no picture for, three running, bring the JPEG back, and the encoder is not given up', async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    w.app.gone = 'the region is not streamed'
    await w.run(1000)
    expect(w.said).toHaveLength(1)
    const before = phone.got.chunks
    await w.run(1000)
    expect(phone.got.chunks).toBeGreaterThan(before + 5)
    expect(phone.got.words).not.toContainEqual(expect.objectContaining({ t: 'video', codec: null }))
    expect(phone.got.jpegs).toBeLessThan(5)
    await w.end()
  })

  it('an app that knows no names answers its JPEG, and nothing is asked of it that it does not know', async () => {
    const w = world()
    w.app.knowsNames = false
    const phone = w.look(true)
    await w.run(3000)
    expect(phone.got.chunks).toBeGreaterThan(20)
    expect(w.app.asked).not.toContain('stream prove')
    expect(w.app.asked).not.toContain('h264 encode by name')
    await w.end()
  })

  it('a still screen by name is sharpened and then only said to stand', async () => {
    const w = world()
    const phone = w.look(true)
    await w.run(3000)
    w.app.still = true
    await w.run(2000)
    const before = phone.got.chunks
    await w.run(3000)
    expect(phone.got.chunks).toBe(before)
    expect(phone.got.words.filter((m) => (m as { t: string }).t === 'same').length).toBeGreaterThan(2)
    await w.end()
  })
})
