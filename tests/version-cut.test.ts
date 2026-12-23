import { describe, expect, it } from 'vitest'
import {
  cutVersionPin,
  type VersionPinRecord
} from '../src/shared/version-pin'

const pin = (version: number, atIndex: number): VersionPinRecord => ({
  version,
  atIndex,
  scrollLine: atIndex * 10,
  cutAt: 1_700_000_000_000
})

describe('cutVersionPin — cutting a version never touches what it cut from', () => {
  it('returns a new pin at the next version', () => {
    const cut = cutVersionPin([pin(1, 3)], { atIndex: 7, scrollLine: 500, cutAt: 42 })
    expect(cut).toEqual({ version: 2, atIndex: 7, scrollLine: 500, cutAt: 42 })
  })

  it('does not mutate the pins it was given', () => {
    const pins = [pin(1, 3)]
    const before = JSON.stringify(pins)
    cutVersionPin(pins, { atIndex: 7, scrollLine: 500, cutAt: 42 })
    expect(JSON.stringify(pins)).toBe(before)
    expect(pins).toHaveLength(1)
  })

  it('carries the manifest it was published as, when it was published', () => {
    const cut = cutVersionPin([], { atIndex: 1, scrollLine: 1, cutAt: 2, manifestId: 'sha256:abc' })
    expect(cut.manifestId).toBe('sha256:abc')
  })

  it('omits manifestId entirely for an unpublished cut rather than storing null', () => {
    expect('manifestId' in cutVersionPin([], { atIndex: 1, scrollLine: 1, cutAt: 2 })).toBe(false)
  })
})

