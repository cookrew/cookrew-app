import { randomUUID } from 'node:crypto'
import { CAST_ENCODER_SCRIPT } from '../shared/cast-encoder-script'
import { namedPictures, readPictureName, type NamedPictures } from './named-picture'

/**
 * WHERE A LIVE VIEW IS ENCODED AS H.264 (cast-encoder.ts).
 *
 * Electron's main process has no WebCodecs; a page has, with the platform's
 * own encoder underneath (VideoToolbox on a Mac). So one hidden window, made
 * on first use and never shown, runs the encoder script
 * (shared/cast-encoder-script.ts) and every viewer gets a session in it. Its
 * session is a partition of its own that grants nothing. A Mac whose page
 * cannot encode H.264 says so once, and every viewer keeps JPEG.
 */

export interface EncodedChunk {
  /** Annex B H.264, base64. */
  readonly data: string
  readonly key: boolean
}

export interface CastEncoderOptions {
  readonly codec: string
  /** Bits per second the encoder aims for. */
  readonly bitrate: number
  readonly framerate: number
}

export interface CastEncoderSession {
  /**
   * The screencast's JPEG in, one chunk out (null: the encoder dropped it).
   * `size` is the picture to encode, which may be a row or two taller than this
   * JPEG: it is drawn at the top left, so a frame that jitters by two rows is a
   * small change, not a new size and a key frame. Rejects when the encoder failed.
   *
   * No "looks the same" short cut: a 64-px fingerprint of a page of text is
   * grey texture, and scrolling it read as no change (measured 11-24, a
   * frozen picture). Pictures that are the same are caught by their bytes.
   */
  encode(jpegBase64: string, key: boolean, timestampMicros: number, size: { width: number; height: number }): Promise<EncodedChunk | null>
  /**
   * One REGION of the JPEG (the layout stream's ROI, main/layout/layout-roi.ts):
   * `source` (JPEG pixels) drawn into `dest` (picture pixels) of a picture of
   * `size`, the rest of the picture keeping its last pixels. With `skipSame`,
   * a picture that did not change gives null (no chunk) unless a key is due.
   */
  encodeRegion?(jpegBase64: string, key: boolean, timestampMicros: number, size: { width: number; height: number }, region: EncodeRegion): Promise<EncodedChunk | null>
  /**
   * Aim for this many bits a second at this frame rate from the next picture
   * on, without a key frame (the line got slower or faster). Absent where the
   * encoder cannot change its aim while open (WebCodecs would start again).
   */
  rate?(bitrate: number, framerate: number): void
  close(): void
}

export interface EncodeRegion {
  readonly source: readonly [number, number, number, number]
  readonly dest: readonly [number, number, number, number]
  readonly skipSame: boolean
}

/** Who a session belongs to: the live view (the default) or a layout stream's ROI. */
export type CastEncoderKind = 'live' | 'roi'

export interface CastEncoderHost {
  /** Can this machine encode `codec` at this size at all. An answer is kept; a failure to ask is not. */
  supported(codec: string, width: number, height: number): Promise<boolean>
  /** A session, or null when CAST_ENCODER_MAX_SESSIONS are open already: that viewer keeps JPEG. */
  open(options: CastEncoderOptions, kind?: CastEncoderKind): CastEncoderSession | null
  /** Sessions open now, and how many are the live view's (ROI streams must leave it room). */
  stats?(): { readonly open: number; readonly live: number }
}

/**
 * Encoders open at once, across every viewer of every card. Each costs a JPEG
 * decode and an encode per frame in the one hidden window, and the platform's
 * hardware sessions run out (VideoToolbox falls back to software). Any one
 * paired device can open sockets, so the cap is here (review 11-24).
 */
export const CAST_ENCODER_MAX_SESSIONS = 4

/** What the host needs of a page: run an expression there and await its result. */
export interface EncoderPage {
  run<T>(expression: string): Promise<T>
}

/**
 * WHAT AN ENCODER RUNS ON. The host above it (createEncoderHost) keeps the
 * session cap, the answers it was given and the bookkeeping; a backend only
 * says how one call is made: a page's WebCodecs in the Electron build
 * (pageBackend), the native app's VideoToolbox under MyGo (shellBackend).
 */
export interface EncoderBackend {
  /** Rejects when it could not be asked (not an answer: asked again later). */
  supported(codec: string, width: number, height: number): Promise<boolean>
  open(id: string, options: CastEncoderOptions): Promise<void>
  encode(id: string, jpegBase64: string, key: boolean, timestampMicros: number, size: { width: number; height: number }, region: EncodeRegion | null): Promise<EncodedChunk | null>
  /** Change what an open encoder aims for (the line got slower or faster). Absent: it keeps its first aim. */
  rate?(id: string, bitrate: number, framerate: number): Promise<void>
  close(id: string): Promise<void>
  /** A call failed: whatever the backend holds may be gone, and the next viewer starts afresh. */
  forget(): void
}

/** A host over any page that runs the script: the hidden window in the app, a Chrome page in the tests. */
export function createCastEncoder(page: () => Promise<EncoderPage>): CastEncoderHost {
  return createEncoderHost(pageBackend(page))
}

/** The page's own calls (cast-encoder-script.ts), each an expression run there. */
export function pageBackend(page: () => Promise<EncoderPage>): EncoderBackend {
  let loaded: Promise<EncoderPage> | null = null
  const ready = (): Promise<EncoderPage> => {
    loaded ??= page().then(async (p) => {
      await p.run<boolean>(CAST_ENCODER_SCRIPT)
      return p
    })
    loaded.catch(() => {
      loaded = null
    })
    return loaded
  }
  const whole = (n: number): number => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0)
  return {
    supported: (codec, width, height) =>
      ready()
        .then((p) => p.run<boolean>(`window.__castEncSupported(${JSON.stringify(codec)}, ${Math.round(width)}, ${Math.round(height)})`))
        .then((ok) => ok === true),
    open: async (id, options) => {
      await (await ready()).run<boolean>(`window.__castEncOpen(${JSON.stringify(id)}, ${JSON.stringify(options)})`)
    },
    encode: async (id, jpegBase64, key, timestampMicros, size, region) => {
      const p = await ready()
      const ts = Math.max(0, Math.round(timestampMicros))
      const expression = region
        ? `window.__castEncEncodeRegion(${JSON.stringify(id)}, ${JSON.stringify(jpegBase64)}, ${key === true}, ${ts}, ${Math.round(size.width)}, ${Math.round(size.height)}, ${[...region.source, ...region.dest].map(whole).join(', ')}, ${region.skipSame === true})`
        : `window.__castEncEncode(${JSON.stringify(id)}, ${JSON.stringify(jpegBase64)}, ${key === true}, ${ts}, ${Math.round(size.width)}, ${Math.round(size.height)})`
      const chunk = await p.run<{ data?: unknown; key?: unknown } | null>(expression)
      return chunk && typeof chunk.data === 'string' && chunk.data.length > 0 ? { data: chunk.data, key: chunk.key === true } : null
    },
    close: async (id) => {
      await (await ready()).run(`window.__castEncClose(${JSON.stringify(id)})`)
    },
    /**
     * A call into the page failed: the window may be gone (closed, or its
     * renderer crashed). The next viewer gets a fresh one, and asks afresh.
     */
    forget: () => {
      loaded = null
    }
  }
}

/** The cap, the answers and the sessions, over one backend. */
export function createEncoderHost(backend: EncoderBackend): CastEncoderHost {
  const answers = new Map<string, Promise<boolean>>()
  let open = 0
  let live = 0
  const forget = (): void => {
    backend.forget()
    answers.clear()
  }
  return {
    supported(codec, width, height) {
      const key = `${codec} ${width}x${height}`
      let answer = answers.get(key)
      if (!answer) {
        const asking: Promise<boolean> = backend
          .supported(codec, width, height)
          .then((ok) => ok === true)
          .catch((error: unknown) => {
            console.error('The live view encoder could not be checked:', error)
            // Not an answer: asked again next time, and on a FRESH page — the window may be gone, and keeping
            // the dead page answered every later viewer with it (the 2026-12-06 storm: ~70 "encoder window is
            // gone" lines, and the recreated window never used).
            forget()
            return false
          })
        answer = asking
        answers.set(key, answer)
      }
      return answer
    },
    open(options, kind = 'live') {
      if (open >= CAST_ENCODER_MAX_SESSIONS) return null
      open += 1
      if (kind === 'live') live += 1
      const id = randomUUID()
      let closed = false
      const opened = backend.open(id, options)
      opened.catch(() => undefined)
      const call = async (region: EncodeRegion | null, jpegBase64: string, key: boolean, timestampMicros: number, size: { width: number; height: number }): Promise<EncodedChunk | null> => {
        try {
          await opened
          if (closed) return null
          return await backend.encode(id, jpegBase64, key, timestampMicros, size, region)
        } catch (error) {
          forget()
          throw error
        }
      }
      const session: CastEncoderSession = {
        encode: (jpegBase64, key, timestampMicros, size) => call(null, jpegBase64, key, timestampMicros, size),
        encodeRegion: (jpegBase64, key, timestampMicros, size, region) => call(region, jpegBase64, key, timestampMicros, size),
        close() {
          if (closed) return
          closed = true
          open -= 1
          if (kind === 'live') live = Math.max(0, live - 1)
          void opened.then(() => backend.close(id)).catch(() => undefined)
        }
      }
      const rate = backend.rate
      if (rate) {
        session.rate = (bitrate, framerate) => {
          if (closed) return
          void opened.then(() => rate(id, Math.round(bitrate), Math.round(framerate))).catch(() => undefined)
        }
      }
      return session
    },
    stats: () => ({ open, live })
  }
}

/** One ask of the native app (electron-shim.ts · shellAsk). */
export type ShellAsk = (channel: string, args: readonly unknown[]) => Promise<unknown>

/** Uint8Array, as an ask's bytes come back; anything else is no bytes. */
const askedBytes = (v: unknown): Uint8Array | null => (v instanceof Uint8Array && v.byteLength > 0 ? v : null)

/** What an encode answered: its access unit, or null for none. */
function chunkOf(answer: Record<string, unknown> | null): EncodedChunk | null {
  const data = askedBytes(answer?.data)
  return data ? { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'), key: answer?.key === true } : null
}

/**
 * The native app's encoder (native/core/shell/h264.go · `$shell:h264`):
 * VideoToolbox, the hardware's own H.264, where cookrewd has no page to run
 * WebCodecs in. Same words, same pictures; a backend that can also change its
 * aim while open, which the bandwidth adaptation (cast-video-out.ts) uses.
 */
export function shellBackend(ask: ShellAsk, names: NamedPictures = namedPictures): EncoderBackend {
  const h264 = (args: Record<string, unknown>): Promise<Record<string, unknown> | null> =>
    ask('$shell:h264', [args]).then((answer) => (typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>) : null))
  return {
    supported: async (codec, width, height) => (await h264({ op: 'supported', codec, width: Math.round(width), height: Math.round(height) }))?.supported === true,
    open: async (id, options) => {
      await h264({ op: 'open', id, codec: options.codec, bitrate: options.bitrate, framerate: options.framerate })
    },
    encode: async (id, jpegBase64, key, timestampMicros, size, region) => {
      const name = readPictureName(jpegBase64)
      const at = { key: key === true, timestamp: Math.max(0, Math.round(timestampMicros)), width: Math.round(size.width), height: Math.round(size.height) }
      if (name) {
        // The app has the picture: it is encoded from its stream, filling the size asked for (a region here is the whole of it, drawn down).
        const answer = await h264({ op: 'encode', id, stream: { rect: { ...name.region }, maxSide: name.maxSide }, ...at })
        names.encoded(name.region, typeof answer?.gone === 'string' ? answer.gone : null)
        return chunkOf(answer)
      }
      const jpeg = Buffer.from(jpegBase64, 'base64')
      const answer = await h264({
        op: 'encode',
        id,
        bytes: new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength),
        ...at,
        ...(region ? { region: { source: [...region.source], dest: [...region.dest], skipSame: region.skipSame === true } } : {})
      })
      return chunkOf(answer)
    },
    rate: async (id, bitrate, framerate) => {
      await h264({ op: 'rate', id, bitrate, framerate })
    },
    close: async (id) => {
      await h264({ op: 'close', id })
    },
    // The app's sessions are its own: nothing here to forget.
    forget: () => undefined
  }
}

/** The app's encoder when this process is cookrewd under the native app on a Mac; null otherwise. */
export function shellCastEncoderFor(shell: { readonly nativeShell?: unknown; readonly shellAsk?: unknown }, platform: NodeJS.Platform = process.platform): CastEncoderHost | null {
  if (platform !== 'darwin' || shell.nativeShell !== true || typeof shell.shellAsk !== 'function') return null
  const ask = shell.shellAsk as ShellAsk
  return createEncoderHost(shellBackend((channel, args) => ask.call(shell, channel, args)))
}

/** No encoder on this machine: nothing is supported and no session opens, so every viewer keeps JPEG. */
export function noCastEncoder(): CastEncoderHost {
  return { supported: async () => false, open: () => null, stats: () => ({ open: 0, live: 0 }) }
}
