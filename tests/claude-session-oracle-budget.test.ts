import { describe, expect, it } from 'vitest'
import { mayLookUpCold, ORACLE_COLD_BUDGET_MS, oracleSweepCovers } from '../src/main/claude-session-oracle'

describe('oracleSweepCovers — a live pane is checked with or without a mirror', () => {
  it('covers a card herdr still holds although no mirror is attached (lazy attach after a restart, 2026-12-21)', () => {
    expect(oracleSweepCovers(false, () => true)).toBe(true)
  })

  it('skips a card with neither a mirror nor a pane, and never asks herdr when a mirror is there', () => {
    expect(oracleSweepCovers(false, () => false)).toBe(false)
    let asked = false
    expect(oracleSweepCovers(true, () => { asked = true; return false })).toBe(true)
    expect(asked).toBe(false)
  })
})

describe('mayLookUpCold — the sweep spends time, not a count, on cold lookups', () => {
  it('always makes the first lookup, however slow the tick already is', () => {
    expect(mayLookUpCold(0, 10_000)).toBe(true)
  })

  it('keeps looking up while the tick has time left (one per tick warmed 56 cards in ~28 min, 2026-12-21)', () => {
    expect(mayLookUpCold(1, 20)).toBe(true)
    expect(mayLookUpCold(6, ORACLE_COLD_BUDGET_MS - 1)).toBe(true)
  })

  it('stops once the budget is spent', () => {
    expect(mayLookUpCold(3, ORACLE_COLD_BUDGET_MS)).toBe(false)
    expect(mayLookUpCold(1, 40, 30)).toBe(false)
  })
})
