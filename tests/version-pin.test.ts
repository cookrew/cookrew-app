import { describe, expect, it } from 'vitest'
import {
  nextVersion,
  type VersionPinRecord
} from '../src/shared/version-pin'

const pin = (version: number, atIndex: number): VersionPinRecord => ({
  version,
  atIndex,
  scrollLine: atIndex * 10,
  cutAt: 1_700_000_000_000
})

describe('nextVersion — pins are monotonic and never reused', () => {
  it('starts at 1', () => {
    expect(nextVersion([])).toBe(1)
  })
  it('continues past the highest, not the count', () => {
    expect(nextVersion([pin(1, 1), pin(3, 3)])).toBe(4)
  })
})
