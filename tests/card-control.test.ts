import { describe, expect, it } from 'vitest'
import { createCardControl } from '../src/main/card-control'
import { MAC_VIEWER, type ViewerWho } from '../src/shared/remote-access'
import { UNNAMED_VIEWER } from '../src/main/cast-viewer'

const phone: ViewerWho = { key: 'device:phone', name: 'Owner iPhone', here: false }
const other: ViewerWho = { key: 'device:tablet', name: 'Owner iPad', here: false }

describe('card control is per card, per paired device, and fails closed', () => {
  it('a paired device takes control and then holds it; another device does not', () => {
    const c = createCardControl({ now: () => 1000, ttlMs: 60_000 })
    expect(c.holds('gh', phone)).toBe(false) // fail closed before any grant
    expect(c.take('gh', phone)).toEqual({ ok: true, until: 61_000 })
    expect(c.holds('gh', phone)).toBe(true)
    // Wrong device: holds only for the device that took it.
    expect(c.holds('gh', other)).toBe(false)
    // And only for the card it was taken on.
    expect(c.holds('other-card', phone)).toBe(false)
    expect(c.holder('gh')).toEqual({ device: 'device:phone', name: 'Owner iPhone', until: 61_000 })
  })

  it('an unpaired (unnamed) viewer and the Mac itself can never take control', () => {
    const c = createCardControl({ now: () => 1000 })
    expect(c.take('gh', UNNAMED_VIEWER)).toMatchObject({ ok: false })
    expect(c.holds('gh', UNNAMED_VIEWER)).toBe(false)
    expect(c.take('gh', MAC_VIEWER)).toMatchObject({ ok: false }) // the Mac drives locally, never via a grant
    expect(c.holder('gh')).toBeNull()
  })

  it('control expires after its lease, and reads as nobody holding', () => {
    let t = 1000
    const c = createCardControl({ now: () => t, ttlMs: 60_000 })
    c.take('gh', phone)
    t = 60_999
    expect(c.holds('gh', phone)).toBe(true)
    t = 61_000 // the lease lapsed
    expect(c.holds('gh', phone)).toBe(false)
    expect(c.holder('gh')).toBeNull()
  })

  it('Stop and hand-back end control at once', () => {
    const c = createCardControl({ now: () => 1000, ttlMs: 60_000 })
    c.take('gh', phone)
    expect(c.stop('gh')).toBe(true) // Stop (or hand-back) revokes
    expect(c.holds('gh', phone)).toBe(false)
    expect(c.holder('gh')).toBeNull()
    expect(c.stop('gh')).toBe(false) // nothing left to stop
  })
})
