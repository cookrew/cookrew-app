import { describe, expect, it } from 'vitest'
import { parseInterval } from '../src/main/routines'

describe('parseInterval: a routine\'s --every is read whole or refused', () => {
  it('reads seconds, minutes, hours and their sums', () => {
    expect(parseInterval('45s')).toBe(45_000)
    expect(parseInterval('30m')).toBe(30 * 60_000)
    expect(parseInterval('2h')).toBe(2 * 3_600_000)
    expect(parseInterval('1h30m')).toBe(90 * 60_000)
    expect(parseInterval(' 10m ')).toBe(10 * 60_000)
  })

  it('takes a bare number as minutes', () => {
    expect(parseInterval('30')).toBe(30 * 60_000)
  })

  it('refuses what it would have read in part', () => {
    // Before: 1.5h was 5 hours, 90min was 90 minutes by luck and 2d30m half an hour.
    for (const said of ['1.5h', '2d30m', '90min', '30 minutes', 'h', '', '-5m', '1h 30m']) {
      expect(() => parseInterval(said), said).toThrow(/Cannot parse interval/)
    }
  })

  it('refuses no time at all', () => {
    expect(() => parseInterval('0')).toThrow(/Cannot parse interval/)
    expect(() => parseInterval('0s')).toThrow(/Cannot parse interval/)
  })
})
