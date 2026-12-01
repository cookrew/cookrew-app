// WHEN A CARD'S REPLICA LINE IS DIALLED AGAIN, AND WHAT THE CARD SHOWS MEANWHILE (replica/replica-redial.ts).
//
// A copy that was drawn and lost its line is dialled again, further apart each
// time, and a failed redial keeps the chain going. A first line that never
// drew a copy (the Mac's switch off, a refused socket) is not dialled again:
// the card stays the picture until it is opened again. While a new line is
// dialled, a card that shows the picture keeps it: it never goes blank to wait.
import { describe, expect, it } from 'vitest'
import { REPLICA_REDIAL_MS, redialWait, viewWhileDialing } from '../src/renderer/src/replica/replica-redial'

describe('redialWait', () => {
  it('a drawn copy that lost its line is dialled again, further apart each time, then no more', () => {
    expect(REPLICA_REDIAL_MS).toEqual([1000, 2000, 4000, 8000, 16000])
    expect(REPLICA_REDIAL_MS.map((_, n) => redialWait(n, true))).toEqual([1000, 2000, 4000, 8000, 16000])
    expect(redialWait(REPLICA_REDIAL_MS.length, true)).toBeNull()
  })

  it('a redial that fails before drawing keeps the chain going', () => {
    expect(redialWait(1, false)).toBe(2000)
    expect(redialWait(4, false)).toBe(16000)
    expect(redialWait(5, false)).toBeNull()
  })

  it('a first line that never drew a copy is not dialled again', () => {
    expect(redialWait(0, false)).toBeNull()
  })
})

describe('viewWhileDialing', () => {
  it('keeps the picture, and why, when the card already shows it', () => {
    expect(viewWhileDialing({ kind: 'picture', reason: 'closed' })).toEqual({ kind: 'picture', reason: 'closed' })
  })

  it('is loading otherwise (bounded by the run: REPLICA_MOUNT_MS)', () => {
    expect(viewWhileDialing({ kind: 'off' })).toEqual({ kind: 'loading' })
    expect(viewWhileDialing({ kind: 'loading' })).toEqual({ kind: 'loading' })
    expect(viewWhileDialing({ kind: 'native', gen: 1, vw: 390, vh: 700, title: 'x' })).toEqual({ kind: 'loading' })
  })
})
