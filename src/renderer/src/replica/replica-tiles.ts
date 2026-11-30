/**
 * A TILE PAINTED INSIDE THE COPIED ELEMENT'S OWN BOX (design section 4).
 *
 * What the copy cannot hold (a cross-origin frame, whose document rrweb never
 * saw; a canvas; a video) is still in it as an element of the right size: rrweb
 * keeps the placeholder. The Mac captures that element's box on the real page
 * (main/replica/replica-tiles.ts) and the phone paints the picture as the
 * placeholder's BACKGROUND, stretched 100% 100% over its border box. So the
 * picture moves, scrolls and scales with the element, and the two ends never
 * have to agree on a coordinate.
 *
 *   one gen       tiles are kept for the newest gen seen, and painted on the
 *                 copy of that gen once it is drawn (`attach`): a tile that
 *                 comes before its copy waits. A tile of an older gen than the
 *                 copy on screen is dropped; a newer gen's first tile lets the
 *                 old gen's go.
 *   one per node  the newest by `seq`; an older one is not even turned into a
 *                 URL. Each picture is a blob: URL of its own (the copy's
 *                 policy admits only blob: and data: pictures), and the last
 *                 one is revoked once the new one is on.
 *   kept on       a change that re-creates the element, or rewrites its style
 *                 attribute, would lose the paint: `repaint` (after each batch
 *                 the copy applies) puts it back where it is missing.
 *   the finger    a painted element takes no pointer events: a cross-origin
 *                 frame's placeholder would hand them to its own empty
 *                 document, out of the copy's reach. The finger on a tile is
 *                 read on the copy's window instead (replica-tile-touch.ts),
 *                 against `targets()`.
 */
import type { ReplicaTile } from '../../../shared/replica-wire'
import type { ReplicaMirror } from './replica-node'

/** How a tile becomes a URL the copy may paint, and is let go. */
export interface TileUrls {
  make(tile: ReplicaTile): string
  revoke(url: string): void
}

/** A painted box the finger may land in. */
export interface TileTarget {
  readonly id: number
  box(): { readonly left: number; readonly top: number; readonly width: number; readonly height: number }
}

export interface TilePainter {
  /** One tile off the line. */
  take(tile: ReplicaTile): void
  /** A copy of `gen` is drawn in `doc`, its nodes named by `mirror`. */
  attach(doc: Document, mirror: ReplicaMirror, gen: number): void
  /** Paint again what a change lost. */
  repaint(): void
  targets(): readonly TileTarget[]
  dispose(): void
}

interface Painted {
  readonly seq: number
  readonly url: string
}

/** The part of a copied element painting touches; its realm is the copy's, so no instanceof. */
interface PaintedElement {
  readonly nodeType: number
  readonly isConnected: boolean
  readonly style: Pick<CSSStyleDeclaration, 'setProperty' | 'getPropertyValue'>
  getBoundingClientRect(): { left: number; top: number; width: number; height: number }
}

const ELEMENT = 1

/** The tile's JPEG bytes. */
export function tileBytes(data: string): Uint8Array<ArrayBuffer> {
  const text = atob(data)
  return Uint8Array.from(text, (char) => char.charCodeAt(0))
}

/** The browser's blob: URLs, one per picture. */
export const blobTileUrls: TileUrls = {
  make: (tile) => URL.createObjectURL(new Blob([tileBytes(tile.data)], { type: 'image/jpeg' })),
  revoke: (url) => URL.revokeObjectURL(url)
}

const imageOf = (url: string): string => `url("${url}")`

const paintOn = (element: PaintedElement, url: string): void => {
  const style = element.style
  if (style.getPropertyValue('background-image') === imageOf(url) && style.getPropertyValue('pointer-events') === 'none') return
  style.setProperty('background-image', imageOf(url), 'important')
  style.setProperty('background-size', '100% 100%', 'important')
  style.setProperty('background-repeat', 'no-repeat', 'important')
  style.setProperty('background-origin', 'border-box', 'important')
  style.setProperty('background-position', '0 0', 'important')
  style.setProperty('pointer-events', 'none', 'important')
}

export interface TilePainterOptions {
  readonly urls?: TileUrls
}

export function createTilePainter(options: TilePainterOptions = {}): TilePainter {
  const urls = options.urls ?? blobTileUrls
  let disposed = false
  /** The newest gen a tile came for, and its newest tile per node. */
  let heldGen = -1
  let held: ReadonlyMap<number, Painted> = new Map()
  let copy: { readonly mirror: ReplicaMirror; readonly gen: number } | null = null

  const elementOf = (id: number): PaintedElement | null => {
    const node = copy?.mirror.getNode?.(id) as unknown as PaintedElement | null | undefined
    return node && node.nodeType === ELEMENT && node.isConnected && node.style ? node : null
  }

  const paint = (id: number): void => {
    const painted = held.get(id)
    const element = copy !== null && copy.gen === heldGen ? elementOf(id) : null
    if (painted && element) paintOn(element, painted.url)
  }

  const letGo = (): void => {
    for (const painted of held.values()) urls.revoke(painted.url)
    held = new Map()
  }

  return {
    take: (tile) => {
      if (disposed || tile.gen < heldGen || (copy !== null && tile.gen < copy.gen)) return
      if (tile.gen > heldGen) {
        letGo()
        heldGen = tile.gen
      }
      const before = held.get(tile.id)
      if (before && before.seq >= tile.seq) return
      held = new Map(held).set(tile.id, { seq: tile.seq, url: urls.make(tile) })
      paint(tile.id)
      if (before) urls.revoke(before.url)
    },
    attach: (_doc, mirror, gen) => {
      if (disposed) return
      copy = { mirror, gen }
      if (heldGen < gen) {
        letGo()
        heldGen = gen
      }
      for (const id of held.keys()) paint(id)
    },
    repaint: () => {
      for (const id of held.keys()) paint(id)
    },
    targets: () => {
      if (copy === null || copy.gen !== heldGen) return []
      return [...held.keys()].flatMap((id) => {
        const element = elementOf(id)
        return element ? [{ id, box: () => element.getBoundingClientRect() }] : []
      })
    },
    dispose: () => {
      disposed = true
      letGo()
      copy = null
    }
  }
}
