import type { ShellApp } from './windows-input'

/**
 * A REGION OF THIS MAC'S SCREEN, STREAMED BY THE MYGO APP (native/core/shell/stream.go).
 *
 * screencapture took ~135 ms a frame (a process, a whole Retina JPEG on disk,
 * decoded and fitted again), so a desk card was watched at 1-4 frames a
 * second. The app streams the region with ScreenCaptureKit instead: fitted on
 * the GPU, only frames in which something changed, the newest one handed over
 * on asking. Whatever it cannot do (locked, no grant, a Mac before 12.3) it
 * says as STREAM_UNAVAILABLE, and the card goes back to screencapture
 * (screen-device.ts · capture), which also sees the lock screen.
 */

export const STREAM_UNAVAILABLE = 'stream-unavailable: '

export interface StreamAsk {
  /** Global points. */
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly maxSide: number
  readonly quality: number
  /** The last frame's seq: an answer of `same` when nothing is newer. */
  readonly since: number
  /** Its name is enough (named-picture.ts): an app that knows no names answers the JPEG. */
  readonly named?: boolean
}

export type StreamAnswer =
  | { readonly same: true; readonly seq: number }
  | { readonly same: false; readonly seq: number; readonly named: true; /** Which of the app's streams it is: another one starts anew. */ readonly stream: number; readonly width: number; readonly height: number }
  | { readonly same: false; readonly seq: number; readonly jpeg: Buffer; readonly width: number; readonly height: number; readonly named?: undefined }

export interface ScreenStreamer {
  (ask: StreamAsk): Promise<StreamAnswer>
  /** One picture of the region both ways, as a JPEG and through the encoder by name: how alike they are, in dB. */
  prove?(ask: Pick<StreamAsk, 'rect' | 'maxSide'>): Promise<{ readonly ok: boolean; readonly db: number }>
}

type Ask = (channel: string, args: readonly unknown[]) => Promise<unknown>

/** Why a stream error is a reason to use screencapture for a while; null: it is no stream refusal. */
export function streamRefusal(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error)
  const at = message.indexOf(STREAM_UNAVAILABLE)
  return at < 0 ? null : message.slice(at + STREAM_UNAVAILABLE.length)
}

export function createShellStreamer(ask: Ask): ScreenStreamer {
  const streamer: ScreenStreamer = async (asked) => {
    const answer = (await ask('$shell:stream', [
      { op: 'frame', rect: { ...asked.rect }, maxSide: Math.round(asked.maxSide), quality: Math.round(asked.quality), since: asked.since, ...(asked.named ? { named: true } : {}) }
    ])) as Record<string, unknown> | null
    const seq = typeof answer?.seq === 'number' ? answer.seq : 0
    if (answer?.same === true) return { same: true, seq }
    if (asked.named && answer?.named === true && typeof answer.width === 'number' && typeof answer.height === 'number')
      return { same: false, seq, named: true, stream: typeof answer.stream === 'number' ? answer.stream : 0, width: answer.width, height: answer.height }
    const jpeg = answer?.jpeg
    if (!(jpeg instanceof Uint8Array) || jpeg.byteLength === 0) throw new Error(`${STREAM_UNAVAILABLE}the app gave no frame`)
    return {
      same: false,
      seq,
      jpeg: Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength),
      width: typeof answer?.width === 'number' ? answer.width : 0,
      height: typeof answer?.height === 'number' ? answer.height : 0
    }
  }
  streamer.prove = async (asked) => {
    const answer = (await ask('$shell:stream', [{ op: 'prove', rect: { ...asked.rect }, maxSide: Math.round(asked.maxSide) }])) as Record<string, unknown> | null
    return { ok: answer?.ok === true, db: typeof answer?.db === 'number' ? answer.db : 0 }
  }
  return streamer
}

/** The app's streamer when this process is cookrewd under the native app on a Mac; null otherwise. */
export function shellStreamerFor(shell: ShellApp, platform: NodeJS.Platform = process.platform): ScreenStreamer | null {
  if (platform !== 'darwin' || shell.nativeShell !== true || typeof shell.shellAsk !== 'function') return null
  const ask = shell.shellAsk as Ask
  return createShellStreamer((channel, args) => ask.call(shell, channel, args))
}
