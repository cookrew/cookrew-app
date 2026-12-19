import type { Roi } from '../shared/use-url'
import type { ShellApp } from './windows-input'

/**
 * A FRAME'S IMAGE WORK UNDER THE MYGO APP.
 *
 * cookrewd has no image codec: its electron shim's nativeImage reads every
 * picture as empty, so a Mac screen's or a phone's frame could never be
 * decoded, cut or fitted there ("the captured image could not be read").
 * The native app can (native/core/shell/image.go · `$shell:image`), and this
 * asks it. Electron's own process keeps using nativeImage (use-instances.ts).
 */

/** JPEG or PNG in; cropped by fractions, fitted to the long side, JPEG out. */
export type FrameEncoder = (input: Buffer, crop: Roi | null, maxSide: number, quality?: number) => Promise<Buffer>

type Ask = (channel: string, args: readonly unknown[]) => Promise<unknown>

const FRAME_QUALITY = 70

export function createShellFrameEncoder(ask: Ask): FrameEncoder {
  return async (input, crop, maxSide, quality) => {
    const q = quality === undefined || !Number.isFinite(quality) ? FRAME_QUALITY : Math.max(1, Math.min(100, Math.round(quality)))
    const asked = { op: 'jpeg', bytes: new Uint8Array(input.buffer, input.byteOffset, input.byteLength), maxSide, quality: q, ...(crop ? { crop: { x: crop.x, y: crop.y, width: crop.width, height: crop.height } } : {}) }
    const answer = (await ask('$shell:image', [asked])) as { jpeg?: unknown } | null
    const jpeg = answer?.jpeg
    if (!(jpeg instanceof Uint8Array) || jpeg.byteLength === 0) throw new Error('the captured image could not be read')
    return Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength)
  }
}

/** The app's encoder when this process is cookrewd under the native app; null in Electron. */
export function shellFrameEncoderFor(shell: ShellApp): FrameEncoder | null {
  if (shell.nativeShell !== true || typeof shell.shellAsk !== 'function') return null
  const ask = shell.shellAsk as Ask
  return createShellFrameEncoder((channel, args) => ask.call(shell, channel, args))
}
