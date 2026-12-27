/**
 * WHAT A PICTURE'S HEAD SAYS, read before anything decodes it: its size, and
 * whether its camera held it another way up (a JPEG's EXIF orientation, which an
 * encoder that hands on stored pixels loses). PNG and JPEG, the two the app's
 * codec reads everywhere; null for anything else and for a head cut short.
 */
export interface PictureHead {
  readonly width: number
  readonly height: number
  readonly turned: boolean
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const u16 = (b: Uint8Array, at: number, little = false): number => (little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1])
const u32 = (b: Uint8Array, at: number, little = false): number =>
  little ? u16(b, at, true) + u16(b, at + 2, true) * 0x10000 : u16(b, at) * 0x10000 + u16(b, at + 2)

const sized = (width: number, height: number, turned: boolean): PictureHead | null =>
  width > 0 && height > 0 ? { width, height, turned } : null

/** The orientation an EXIF segment names, 1 (upright) when it names none. */
function orientationOf(b: Uint8Array, from: number, to: number): number {
  // "Exif\0\0", then a TIFF header whose first folder holds the tag 0x0112.
  if (to - from < 14 || u32(b, from) !== 0x45786966) return 1
  const tiff = from + 6
  const little = b[tiff] === 0x49
  const folder = tiff + u32(b, tiff + 4, little)
  if (folder + 2 > to) return 1
  for (let i = 0, n = u16(b, folder, little); i < n; i++) {
    const at = folder + 2 + i * 12
    if (at + 12 > to) return 1
    if (u16(b, at, little) === 0x0112) return u16(b, at + 8, little)
  }
  return 1
}

function jpegHead(b: Uint8Array): PictureHead | null {
  let turned = false
  for (let at = 2; at + 4 <= b.length; ) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]
    // Fill bytes, and the markers with no length.
    if (marker === 0xff) at += 1
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2
    else {
      const end = at + 2 + u16(b, at + 2)
      // A frame header: SOF0 to SOF15, but for the three that are tables (DHT, JPG, DAC).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return at + 9 <= b.length ? sized(u16(b, at + 7), u16(b, at + 5), turned) : null
      }
      // The scan began, or the picture ended, with no frame named.
      if (marker === 0xda || marker === 0xd9 || end > b.length) return null
      if (marker === 0xe1) turned ||= orientationOf(b, at + 4, end) > 1
      at = end
    }
  }
  return null
}

export function pictureHead(b: Uint8Array): PictureHead | null {
  if (b.length >= 24 && PNG.every((byte, i) => b[i] === byte)) return sized(u32(b, 16), u32(b, 20), false)
  return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 ? jpegHead(b) : null
}
