// What the layout stream says, read strictly on both ends (shared/layout-wire.ts).
import { describe, expect, it } from 'vitest'
import { LAYOUT_CHUNK, LAYOUT_MOVE_POINTS_MAX, LAYOUT_TEXT_MAX, isLayoutSocketPath, layoutEncodingAsked, layoutParts, layoutSocketPath, readLayoutDown, readLayoutUp } from '../src/shared/layout-wire'
import { layoutLineRefused } from '../src/main/layout/layout-line'

describe('phone → Mac', () => {
  it('reads the finger, the keys and the view, and nothing else', () => {
    expect(readLayoutUp({ t: 'lhi', vw: 390, vh: 800, dpr: 3 })).toEqual({ t: 'lhi', vw: 390, vh: 800, dpr: 3 })
    expect(readLayoutUp({ t: 'ldown', seq: 1, kind: 'touch', x: 10, y: 20, sy: 0 })).toEqual({ t: 'ldown', seq: 1, kind: 'touch', x: 10, y: 20, sy: 0 })
    expect(readLayoutUp({ t: 'lmove', pts: [{ t: 16, x: 1, y: 2, seq: 2 }] })).toEqual({ t: 'lmove', pts: [{ t: 16, x: 1, y: 2, seq: 2 }] })
    expect(readLayoutUp({ t: 'lup', seq: 3, t0: 100, x: 1, y: 2 })).not.toBeNull()
    expect(readLayoutUp({ t: 'lkey', seq: 4, key: 'Enter' })).not.toBeNull()
    expect(readLayoutUp({ t: 'ltext', seq: 5, text: 'hi' })).not.toBeNull()
  })

  it('refuses keys outside the list, oversize text, too many points, odd kinds and non-finite numbers', () => {
    expect(readLayoutUp({ t: 'lkey', seq: 1, key: 'Meta' })).toBeNull()
    expect(readLayoutUp({ t: 'ltext', seq: 1, text: 'x'.repeat(LAYOUT_TEXT_MAX + 1) })).toBeNull()
    expect(readLayoutUp({ t: 'lmove', pts: Array.from({ length: LAYOUT_MOVE_POINTS_MAX + 1 }, (_, i) => ({ t: i, x: 0, y: 0, seq: i + 1 })) })).toBeNull()
    expect(readLayoutUp({ t: 'ldown', seq: 1, kind: 'pen', x: 0, y: 0, sy: 0 })).toBeNull()
    expect(readLayoutUp({ t: 'ldown', seq: 1, kind: 'touch', x: NaN, y: 0, sy: 0 })).toBeNull()
    expect(readLayoutUp({ t: 'lhi', vw: 390, vh: 800, dpr: 50 })).toBeNull()
    expect(readLayoutUp({ t: 'eval', code: '1' })).toBeNull()
    expect(readLayoutUp('lhi')).toBeNull()
  })
})

describe('Mac → phone', () => {
  it('reads updates in parts, plain and gzip, and refuses a gzip part 0 that is not gzip', () => {
    expect(readLayoutDown({ t: 'lupd', kind: 'list', gen: 1, seq: 1, echo: 0, part: 0, parts: 1, data: '{}' })).not.toBeNull()
    expect(readLayoutDown({ t: 'lupd', kind: 'delta', gen: 1, seq: 2, echo: 0, part: 0, parts: 1, data: 'H4sIAAAA', enc: 'gzip' })).not.toBeNull()
    expect(readLayoutDown({ t: 'lupd', kind: 'delta', gen: 1, seq: 2, echo: 0, part: 0, parts: 1, data: 'AAAA', enc: 'gzip' })).toBeNull()
    expect(readLayoutDown({ t: 'lupd', kind: 'list', gen: 1, seq: 1, echo: 0, part: 1, parts: 1, data: '' })).toBeNull()
    expect(readLayoutDown({ t: 'lupd', kind: 'list', gen: 1, seq: 1, echo: 0, part: 0, parts: 1, data: 'x'.repeat(LAYOUT_CHUNK + 1) })).toBeNull()
  })

  it('reads video with a rect and base64, images by id, and the picture reasons', () => {
    expect(readLayoutDown({ t: 'rvideo', gen: 1, id: 5, seq: 1, w: 320, h: 160, key: true, rect: [0, 0, 160, 80], data: 'AAAA' })).not.toBeNull()
    expect(readLayoutDown({ t: 'rvideo', gen: 1, id: 5, seq: 1, w: 4000, h: 160, key: true, rect: [0, 0, 160, 80], data: 'AAAA' })).toBeNull()
    expect(readLayoutDown({ t: 'limg', gen: 1, id: 2, part: 0, parts: 1, data: 'AAAA' })).not.toBeNull()
    expect(readLayoutDown({ t: 'limg', gen: 1, id: 2, part: 0, parts: 1, data: 'not base64!' })).toBeNull()
    expect(readLayoutDown({ t: 'lpicture', reason: 'payment' })).toEqual({ t: 'lpicture', reason: 'payment' })
    expect(readLayoutDown({ t: 'lpicture', reason: 'whatever' })).toBeNull()
    expect(readLayoutDown({ t: 'rhello', v: 1, gen: 1, title: '', vw: 1, vh: 1 })).toBeNull()
  })

  it('parts cut on whole base64 quads', () => {
    const text = 'A'.repeat(LAYOUT_CHUNK * 2 + 8)
    const parts = layoutParts(text)
    expect(parts.length).toBe(3)
    expect(parts.join('')).toBe(text)
    expect(parts.every((part) => part.length % 4 === 0)).toBe(true)
  })
})

describe('the door is the card layout socket', () => {
  it('the layout path is its own socket, refused on the plain relay line', () => {
    const path = layoutSocketPath('card 1', true)
    expect(path).toBe('/api/browser/card%201/layout?enc=gzip')
    const url = new URL(path, 'http://x')
    expect(isLayoutSocketPath(url.pathname)).toBe(true)
    expect(layoutEncodingAsked(url.searchParams)).toBe('gzip')
    expect(layoutLineRefused(path, true)).toBe(true)
    expect(layoutLineRefused(path, false)).toBe(false)
    expect(isLayoutSocketPath(`/api/browser/${'x'.repeat(300)}/layout`)).toBe(true)
    expect(isLayoutSocketPath('/api/browser/card/replicax')).toBe(false)
  })
})
