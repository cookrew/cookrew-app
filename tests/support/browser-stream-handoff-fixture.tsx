import { createRoot } from 'react-dom/client'
import { MobileBrowserFrame } from '../../src/renderer/src/MobileBrowserFrame'
import { setDataPlane } from '../../src/renderer/src/data-plane'
import { setRtcLink } from '../../src/renderer/src/rtc-plane'
import { CAST_CODEC } from '../../src/shared/cast-video'

const sockets: TestSocket[] = []
const decoders: TestDecoder[] = []
const trace: string[] = []
const jpegDecodes: (() => void)[] = []
const decodeJpeg = window.createImageBitmap.bind(window)

function picture(color: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 32, 32)
  return canvas
}

class TestSocket {
  static readonly OPEN = 1
  readyState = 0
  readonly index = sockets.length
  readonly sent: { t: string; n?: number }[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null

  constructor() { sockets.push(this) }
  open(): void { this.readyState = TestSocket.OPEN; this.onopen?.() }
  close(): void { this.readyState = 3; trace.push(`close-${this.index}`); this.onclose?.() }
  send(json: string): void { this.sent.push(JSON.parse(json)) }
  receive(message: object): void { this.onmessage?.({ data: JSON.stringify(message) }) }
}

class TestDecoder {
  static async isConfigSupported(): Promise<{ supported: boolean }> { return { supported: true } }
  state = 'unconfigured'
  readonly chunks: number[] = []
  readonly index = decoders.length

  constructor(private readonly init: VideoDecoderInit) { decoders.push(this) }
  configure(): void { this.state = 'configured' }
  close(): void { this.state = 'closed' }
  decode(chunk: EncodedVideoChunk): void {
    this.chunks.push(chunk.timestamp)
    const color = this.index === 0 ? 'red' : 'lime'
    this.init.output(new VideoFrame(picture(color), { timestamp: chunk.timestamp }))
  }
}

Object.assign(window, {
  COOKREW_MOBILE: 1,
  WebSocket: TestSocket,
  VideoDecoder: TestDecoder,
  createImageBitmap: (blob: Blob) => new Promise<ImageBitmap>((resolve, reject) => {
    jpegDecodes.push(() => { void decodeJpeg(blob).then(resolve, reject) })
  })
})

const drawImage = CanvasRenderingContext2D.prototype.drawImage
CanvasRenderingContext2D.prototype.drawImage = function (
  this: CanvasRenderingContext2D,
  ...args: unknown[]
): void {
  if (this.canvas.classList.contains('browser-frame-canvas')) trace.push('paint')
  Reflect.apply(drawImage, this, args)
} as typeof drawImage

function ready(index: number, revision: number): void {
  sockets[index].open()
  sockets[index].receive({ t: 'ready', w: 390, h: 700, mobile: true, revision })
  sockets[index].receive({ t: 'video', codec: CAST_CODEC })
}

function chunk(index: number, n: number, revision: number, key = true): void {
  sockets[index].receive({ t: 'vframe', n, seq: n, key, codec: CAST_CODEC, w: 32, h: 32, data: 'AA==', meta: { revision } })
}

const canvas = (): HTMLCanvasElement => document.querySelector<HTMLCanvasElement>('.browser-frame-canvas')!
Object.assign(window, {
  handoff: {
    sockets, decoders, trace, jpegDecodes, ready, chunk,
    move() {
      setRtcLink({ isOpen: () => true, openSocket: () => new TestSocket() } as unknown as Parameters<typeof setRtcLink>[0])
      setDataPlane({ kind: 'stun', origin: '', transport: 'rtc' })
    },
    control(index: number, revision: number) {
      sockets[index].receive({ t: 'viewport-state', width: 390, height: 700, mobile: true, revision, owner: 'self', viewerCount: 1, agentHeld: false, transitioning: false })
    },
    jpeg(index: number, revision: number) {
      const data = picture('blue').toDataURL('image/jpeg').split(',')[1]
      sockets[index].receive({ t: 'frame', seq: 1, data, meta: { revision } })
    },
    shown: () => canvas().classList.contains('ready') && !document.querySelector('.browser-frame-loading'),
    pixel: () => [...canvas().getContext('2d')!.getImageData(0, 0, 1, 1).data],
    state: () => document.querySelector<HTMLElement>('.browser-frame')!.dataset.streamState
  }
})

createRoot(document.getElementById('root')!).render(
  <MobileBrowserFrame browserId="handoff" open streamEnabled desktopStreamToken={null} fallback="loading" />
)
