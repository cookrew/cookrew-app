// THE PHONE PAINTS A TILE INSIDE THE COPIED ELEMENT'S OWN BOX (renderer/replica/replica-tiles.ts).
//
// The element is the placeholder rrweb kept (a cross-origin frame with no
// document, a canvas, a video): the tile is its background, stretched to its
// border box, so it moves and scales with it and never needs a coordinate.
import { describe, expect, it } from 'vitest'
import { createTilePainter, tileBytes } from '../src/renderer/src/replica/replica-tiles'
import type { ReplicaTile } from '../src/shared/replica-wire'
import { FakeTileElement, FakeTileMirror } from './support/replica-fake-tile'

const tile = (id: number, seq: number, gen = 2): ReplicaTile => ({ t: 'rtile', gen, id, seq, w: 300, h: 200, data: '/9j/AAAA' })

function rig() {
  const made: string[] = []
  const revoked: string[] = []
  const painter = createTilePainter({
    urls: {
      make: (one) => {
        const url = `blob:tile-${one.gen}-${one.id}-${one.seq}`
        made.push(url)
        return url
      },
      revoke: (url) => void revoked.push(url)
    }
  })
  const mirror = new FakeTileMirror()
  const frame = new FakeTileElement('iframe')
  mirror.set(9, frame)
  const doc = {} as Document
  return { painter, mirror, frame, made, revoked, doc }
}

const look = (element: FakeTileElement) => ({
  image: element.style.getPropertyValue('background-image'),
  size: element.style.getPropertyValue('background-size'),
  repeat: element.style.getPropertyValue('background-repeat'),
  origin: element.style.getPropertyValue('background-origin'),
  pointer: element.style.getPropertyValue('pointer-events')
})

describe('painting a tile', () => {
  it('is the element’s background, stretched 100% 100% over its border box, and the finger passes through to the copy', () => {
    const { painter, mirror, frame, doc } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 1))
    expect(look(frame)).toEqual({ image: 'url("blob:tile-2-9-1")', size: '100% 100%', repeat: 'no-repeat', origin: 'border-box', pointer: 'none' })
    expect(frame.style.getPropertyPriority('background-image')).toBe('important')
    expect(frame.style.getPropertyPriority('background-size')).toBe('important')
  })

  it('a tile that comes before its copy is drawn waits, and is painted once the copy of its gen is there', () => {
    const { painter, mirror, frame, doc } = rig()
    painter.take(tile(9, 1))
    expect(look(frame).image).toBe('')
    painter.attach(doc, mirror, 2)
    expect(look(frame).image).toBe('url("blob:tile-2-9-1")')
  })

  it('a newer tile replaces the last, whose blob URL is let go once the new one is on', () => {
    const { painter, mirror, frame, doc, revoked } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 1))
    painter.take(tile(9, 2))
    expect(look(frame).image).toBe('url("blob:tile-2-9-2")')
    expect(revoked).toEqual(['blob:tile-2-9-1'])
  })

  it('a tile older than the one painted (a late one) is not even made into a URL', () => {
    const { painter, mirror, frame, doc, made } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 3))
    painter.take(tile(9, 2))
    painter.take(tile(9, 3))
    expect(made).toEqual(['blob:tile-2-9-3'])
    expect(look(frame).image).toBe('url("blob:tile-2-9-3")')
  })

  it('a tile of an older gen than the copy is dropped; one of a newer gen waits for its copy and the old gen’s go', () => {
    const { painter, mirror, frame, doc, made, revoked } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 1))
    painter.take(tile(9, 5, 1))
    expect(made).toEqual(['blob:tile-2-9-1'])
    painter.take(tile(9, 1, 3))
    expect(look(frame).image).toBe('url("blob:tile-2-9-1")')
    expect(revoked).toEqual(['blob:tile-2-9-1'])
    const next = new FakeTileElement('iframe')
    const nextMirror = new FakeTileMirror()
    nextMirror.set(9, next)
    painter.attach(doc, nextMirror, 3)
    expect(look(next).image).toBe('url("blob:tile-3-9-1")')
  })

  it('a node the copy does not have yet is painted when a change adds it; a style the page rewrote is painted again', () => {
    const { painter, mirror, doc } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(11, 1))
    const late = new FakeTileElement('canvas')
    mirror.set(11, late)
    painter.repaint()
    expect(look(late).image).toBe('url("blob:tile-2-11-1")')
    late.style.wipe()
    painter.repaint()
    expect(look(late)).toMatchObject({ image: 'url("blob:tile-2-11-1")', size: '100% 100%', pointer: 'none' })
  })

  it('never paints a node that is not an element, or no longer in the copy', () => {
    const { painter, mirror, frame, doc } = rig()
    frame.isConnected = false
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 1))
    expect(look(frame).image).toBe('')
    expect(painter.targets()).toEqual([])
  })

  it('names the painted boxes, for the finger (replica-tile-touch.ts)', () => {
    const { painter, mirror, doc } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 1))
    const targets = painter.targets()
    expect(targets.map((target) => target.id)).toEqual([9])
    expect(targets[0]?.box()).toMatchObject({ left: 20, top: 100, width: 300, height: 200 })
  })

  it('lets every URL go when it is done', () => {
    const { painter, mirror, doc, revoked } = rig()
    painter.attach(doc, mirror, 2)
    painter.take(tile(9, 1))
    painter.take(tile(10, 2))
    painter.dispose()
    expect(revoked.sort()).toEqual(['blob:tile-2-10-2', 'blob:tile-2-9-1'])
    painter.take(tile(9, 3))
    expect(revoked).toHaveLength(2)
  })
})

describe('a tile’s bytes', () => {
  it('are the JPEG the base64 says', () => {
    expect([...tileBytes('/9j/AA==')]).toEqual([0xff, 0xd8, 0xff, 0x00])
  })
})
