import type { ImageBytes } from '../shared/prompt-images'
import { pictureHead } from '../shared/picture-head'
import { contentTag } from './http-compress'
import type { FrameEncoder } from './shell-image'

/**
 * A PICTURE AS A CONVERSATION'S ROW SHOWS IT. A row draws 112 by 84 and was
 * sent the picture whole: 428 KB at the median of this machine's conversations,
 * 1.1 MB at p90 (2026-12-27), 19 s and 52 s on a line of 22 KB/s. Asked with
 * `side=336`, the picture comes with its long side that long (3 pixels a point),
 * made by the native app, the daemon having no codec (shell-image.ts).
 *
 * The whole picture instead, as without `side`, whenever a small one is not to
 * be had: no app beside this process (a sandbox), a format it does not read, a
 * photo its camera held another way up, a size not worth asking for, one that
 * takes too long. A small one that comes late is kept for the next ask.
 */

/** The sizes a caller may ask for: one, so nobody makes this machine keep a hundred. */
export const SMALL_SIDES: readonly number[] = [336]
/** Past this the app is not asked to decode it: a long screenshot is under, a crafted one is over. */
export const SMALL_MAX_PIXELS = 40_000_000
/** A picture this light is sent as it is. */
export const SMALL_WORTH_BYTES = 24 * 1024
const SMALL_QUALITY = 75
/** How long an ask waits, its turn included. */
export const SMALL_WAIT_MS = 3_000
/** The app's window is drawn by the process that makes them: two at a time leave it its own work. */
const AT_ONCE = 2
/** Some 800 of them. */
const KEPT_BYTES = 8 * 1024 * 1024

export interface SmallPictures {
  /** The picture with its long side `side` at most, or null: send it whole. */
  small(image: ImageBytes, side: number): Promise<ImageBytes | null>
}

export interface SmallPictureDeps {
  /** The app's encoder; null where there is none. It answers later, a failure too: one that threw at once would leave its picture `making` for good. */
  readonly encode: FrameEncoder | null
  readonly waitMs?: number
  readonly keptBytes?: number
}

export function createSmallPictures({ encode, waitMs = SMALL_WAIT_MS, keptBytes = KEPT_BYTES }: SmallPictureDeps): SmallPictures {
  // Least recently asked first: a hit is put in again.
  const kept = new Map<string, ImageBytes>()
  let held = 0
  const making = new Map<string, Promise<ImageBytes | null>>()
  const waiting: (() => void)[] = []
  let busy = 0

  const keep = (key: string, image: ImageBytes): void => {
    kept.set(key, image)
    held += image.bytes.length
    for (const [old, one] of kept) {
      if (held <= keptBytes) break
      kept.delete(old)
      held -= one.bytes.length
    }
  }

  const make = async (key: string, image: ImageBytes, side: number, asked: FrameEncoder): Promise<ImageBytes | null> => {
    if (busy >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
    else busy += 1
    try {
      const whole = Buffer.from(image.bytes.buffer, image.bytes.byteOffset, image.bytes.length)
      const bytes = await asked(whole, null, side, SMALL_QUALITY)
      if (bytes.length >= image.bytes.length) return null
      const small = { mime: 'image/jpeg', bytes }
      keep(key, small)
      return small
    } catch (error) {
      console.error('a small picture could not be made:', error instanceof Error ? error.message : 'unknown')
      return null
    } finally {
      making.delete(key)
      // Its place goes to the next in line, or is free.
      const next = waiting.shift()
      if (next) next()
      else busy -= 1
    }
  }

  return {
    async small(image, side) {
      if (encode === null || !SMALL_SIDES.includes(side) || image.bytes.length <= SMALL_WORTH_BYTES) return null
      const head = pictureHead(image.bytes)
      if (head === null || head.turned || head.width * head.height > SMALL_MAX_PIXELS || Math.max(head.width, head.height) <= side) return null
      const key = `${side}:${contentTag(Buffer.from(image.bytes.buffer, image.bytes.byteOffset, image.bytes.length))}`
      const hit = kept.get(key)
      if (hit) {
        kept.delete(key)
        kept.set(key, hit)
        return hit
      }
      let coming = making.get(key)
      if (coming === undefined) {
        coming = make(key, image, side, encode)
        making.set(key, coming)
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs)
      })
      try {
        return await Promise.race([coming, late])
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
