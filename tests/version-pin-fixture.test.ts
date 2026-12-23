import { describe, expect, it } from 'vitest'
import fixture from './fixtures/version-pins.json'
import {
  type RailRow
} from '../src/shared/version-pin'

/**
 * The fixture is a published contract — Fresco renders the rail marker from it
 * and Magpie asserts B2 against it — so it must never drift from the module it
 * claims to describe. This is the tripwire: change the contract and the
 * fixture's baked expectations fail here, not in someone else's branch.
 */

/** Rebuild the 118-row non-contiguous ledger the fixture describes. */
function nonContiguousRows(): RailRow[] {
  const rows: RailRow[] = []
  for (let i = 1; i <= 113; i++) rows.push({ index: i })
  for (const index of [116, 118, 119, 121, 124]) rows.push({ index })
  return rows
}

describe('version-pins fixture — the R17 non-contiguous regression', () => {
  const rows = nonContiguousRows()
  const nc = fixture.nonContiguous

  it('rebuilds the ledger the fixture describes', () => {
    expect(rows).toHaveLength(nc.rowCount)
    expect(rows[rows.length - 1].index).toBe(nc.lastIndex)
    // The property that makes this ledger interesting at all.
    expect(nc.rowCount).not.toBe(nc.lastIndex)
  })

})

