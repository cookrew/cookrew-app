/**
 * A SCREEN'S PICTURE BY NAME (native/core/shell/stream_held.go).
 *
 * The app streams a watched screen and encodes it for the viewers. The picture went from the one to the other as a
 * JPEG through this process and back: some 50 of the 65 ms a frame took at 2560 wide (2026-12-27). When every one that
 * looks takes H.264, the app is asked for the picture's name instead, and the encoder is given the name. It travels
 * where the JPEG did, as the one string a frame is held, compared and encoded by, so nothing between knows of it.
 *
 * A name is no picture: whoever needs the bytes (a JPEG viewer, an agent's look) has the screen captured as before.
 */

export interface PictureRegion {
  /** Global points. */
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PictureName {
  readonly region: PictureRegion
  readonly maxSide: number
  readonly seq: number
}

/** Not base64's: no picture's bytes begin so. */
const NAMED = 'screen:'
const SHAPE = /^screen:(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)@(\d+)#(\d+)$/

export const regionKey = (r: PictureRegion): string => `${r.x},${r.y},${r.width},${r.height}`

export const pictureName = (name: PictureName): string => `${NAMED}${regionKey(name.region)}@${name.maxSide}#${name.seq}`

export const isPictureName = (picture: string): boolean => picture.startsWith(NAMED)

export function readPictureName(picture: string): PictureName | null {
  const m = isPictureName(picture) ? SHAPE.exec(picture) : null
  if (!m) return null
  const [x, y, width, height, maxSide, seq] = m.slice(1).map(Number)
  return { region: { x, y, width, height }, maxSide, seq }
}

/** Names in a row the encoder found no picture for, after which a screen goes back to JPEG. */
const LOST_MOST = 3

/**
 * WHICH SCREENS MAY GO BY NAME. One whose picture came out unlike its JPEG, or whose names found no picture three
 * times running, goes as JPEG until somebody new looks at it. Said in the log once, without the picture.
 */
export class NamedPictures {
  private readonly refused = new Set<string>()
  private readonly lost = new Map<string, number>()
  private readonly counts = new Map<string, number>()

  constructor(private readonly log: (line: string) => void = (line) => console.error(line)) {}

  trusts(region: PictureRegion): boolean {
    return !this.refused.has(regionKey(region))
  }

  refuse(region: PictureRegion, why: string): void {
    const key = regionKey(region)
    if (this.refused.has(key)) return
    this.refused.add(key)
    this.lost.delete(key)
    this.counts.set(key, this.refusals(region) + 1)
    this.log(`A watched screen goes as JPEG until its next viewer: ${why}`)
  }

  /** The encoder was given a name and had its picture, or did not (the stream ended, the screen locked). */
  encoded(region: PictureRegion, gone: string | null): void {
    const key = regionKey(region)
    if (gone === null) return void this.lost.delete(key)
    const times = (this.lost.get(key) ?? 0) + 1
    this.lost.set(key, times)
    if (times >= LOST_MOST) this.refuse(region, `${times} pictures in a row were not there to encode (${gone})`)
  }

  /** Somebody new looks: it may be tried again. */
  forgive(region: PictureRegion): void {
    this.refused.delete(regionKey(region))
    this.lost.delete(regionKey(region))
  }

  /** How often this screen was refused since the app began, for the viewers' reports. */
  refusals(region: PictureRegion): number {
    return this.counts.get(regionKey(region)) ?? 0
  }
}

/** The one the screens and the encoder of this process share. */
export const namedPictures = new NamedPictures()
