/**
 * THE PICTURES A LAYOUT LIST DRAWS (layout-gl.ts reads them).
 *
 * Images come only as `limg` parts on the line, by the small id the list gives
 * them inside one gen, never as an address: the phone fetches nothing. Parts
 * are held per (gen, id) until whole, then decoded with the type the LIST
 * names (a blob typed by the Mac's list, never sniffed from a header). A new gen
 * forgets every held part and picture. Inline svgs (op 8) are markup the Mac
 * rebuilt with no address in it, decoded as svg images.
 *
 * Bounded: parts held across ids (LAYOUT_HELD_MAX characters), and each image
 * to the wire's own part count; a part out of place drops that image.
 */
import type { LayoutList } from '../../../shared/layout-list'
import { LAYOUT_IMAGE_PARTS_MAX, type LayoutImageChunk } from '../../../shared/layout-wire'
import { fromBase64 } from '../replica/replica-inflate'
import type { Decoded } from './layout-gl'

/** Base64 characters held for images not yet whole, across all of them. */
export const LAYOUT_HELD_MAX = 24 * 1024 * 1024
/** Svgs decoded and kept per gen. */
const SVGS_MAX = 2000

interface Held {
  readonly parts: (string | undefined)[]
  got: number
}

export interface LayoutImages {
  readonly images: Map<number, Decoded | null>
  readonly svgs: Map<string, Decoded | null>
  /** One part; resolves true when an image became drawable. */
  take(chunk: LayoutImageChunk, list: LayoutList | null): Promise<boolean>
  /** The list named new images or svgs: whole images waiting for their type, and new svgs, are decoded. */
  sync(list: LayoutList): Promise<boolean>
  /** A new gen: everything of the last one goes. */
  reset(gen: number): void
  /** Bytes of images received (decoded size of the base64), for the stats. */
  bytes(): number
}

async function decodeBlob(blob: Blob, mime: string): Promise<Decoded> {
  if (mime === 'image/svg+xml' || mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon') {
    const url = URL.createObjectURL(blob)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      return { src: img, w: img.naturalWidth || 150, h: img.naturalHeight || 150, vector: mime === 'image/svg+xml' }
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
  }
  const bitmap = await createImageBitmap(blob)
  return { src: bitmap, w: bitmap.width, h: bitmap.height, vector: false }
}

export function createLayoutImages(): LayoutImages {
  let gen = -1
  const images = new Map<number, Decoded | null>()
  const svgs = new Map<string, Decoded | null>()
  const held = new Map<number, Held>()
  /** Whole images whose type the list has not named yet. */
  const whole = new Map<number, Uint8Array>()
  let heldChars = 0
  let received = 0

  const mimeOf = (list: LayoutList | null, id: number): string | null => list?.imgs.find((img) => img[0] === id)?.[2] ?? null

  async function decode(id: number, bytes: Uint8Array, mime: string, at: number): Promise<boolean> {
    try {
      const decoded = await decodeBlob(new Blob([bytes as BlobPart], { type: mime }), mime)
      if (at !== gen) return false
      images.set(id, decoded)
      return true
    } catch {
      if (at === gen) images.set(id, null)
      return false
    }
  }

  function drop(id: number): void {
    const one = held.get(id)
    if (!one) return
    for (const part of one.parts) heldChars -= part?.length ?? 0
    held.delete(id)
  }

  return {
    images,
    svgs,
    async take(chunk, list) {
      if (chunk.gen !== gen || images.has(chunk.id) || chunk.parts > LAYOUT_IMAGE_PARTS_MAX) return false
      let one = held.get(chunk.id)
      if (one && one.parts.length !== chunk.parts) {
        drop(chunk.id)
        one = undefined
      }
      if (!one) {
        one = { parts: new Array<string | undefined>(chunk.parts).fill(undefined), got: 0 }
        held.set(chunk.id, one)
      }
      if (one.parts[chunk.part] !== undefined) return false
      if (heldChars + chunk.data.length > LAYOUT_HELD_MAX) {
        drop(chunk.id)
        images.set(chunk.id, null)
        return false
      }
      one.parts[chunk.part] = chunk.data
      one.got += 1
      heldChars += chunk.data.length
      if (one.got < chunk.parts) return false
      const text = one.parts.join('')
      drop(chunk.id)
      const bytes = fromBase64(text)
      if (bytes === null) {
        images.set(chunk.id, null)
        return false
      }
      received += bytes.length
      const mime = mimeOf(list, chunk.id)
      if (mime === null) {
        whole.set(chunk.id, bytes)
        return false
      }
      return decode(chunk.id, bytes, mime, gen)
    },
    async sync(list) {
      const at = gen
      const jobs: Promise<boolean>[] = []
      for (const [id, bytes] of [...whole]) {
        const mime = mimeOf(list, id)
        if (mime === null) continue
        whole.delete(id)
        jobs.push(decode(id, bytes, mime, at))
      }
      const markups = new Set<string>()
      for (const entry of list.e) for (const op of entry.o) if (op[0] === 8 && typeof op[5] === 'string' && !svgs.has(op[5])) markups.add(op[5])
      for (const markup of markups) {
        if (svgs.size >= SVGS_MAX) break
        svgs.set(markup, null)
        jobs.push(
          decodeBlob(new Blob([markup], { type: 'image/svg+xml' }), 'image/svg+xml').then(
            (decoded) => {
              if (at !== gen) return false
              svgs.set(markup, decoded)
              return true
            },
            () => false
          )
        )
      }
      const done = await Promise.all(jobs)
      return done.some(Boolean)
    },
    reset(next) {
      gen = next
      images.clear()
      svgs.clear()
      held.clear()
      whole.clear()
      heldChars = 0
    },
    bytes: () => received
  }
}
