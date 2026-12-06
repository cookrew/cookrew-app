// WHEN A CARD'S LAYOUT LINE IS DIALLED AGAIN (layout/layout-redial.ts).
//
// A line that drew is redialled, further apart each time. A FIRST line that never drew on the relay is not: the
// Mac's switch is off, and redialling only flaps. The direct line is the exception: when it dies before drawing,
// the relay is still there, so it is redialled a bounded number of times and the relay takes over.
import { describe, expect, it } from 'vitest'
import {
  LAYOUT_DIRECT_RECOVERIES,
  LAYOUT_REDIAL_MS,
  directRecoveryWait,
  redialWait
} from '../src/renderer/src/layout/layout-redial'

describe('a line that drew', () => {
  it('is redialled on a growing wait, and the budget runs out rather than flapping for ever', () => {
    expect(LAYOUT_REDIAL_MS.map((_, redials) => redialWait(redials, true))).toEqual([...LAYOUT_REDIAL_MS])
    expect(redialWait(LAYOUT_REDIAL_MS.length, true)).toBeNull()
  })
})

describe('a line that never drew', () => {
  it('is not redialled on the relay: the Mac refused it, and redialling would only flap', () => {
    expect(redialWait(0, false)).toBeNull()
  })

  it('is redialled on the direct line so the relay can take over, a bounded number of times', () => {
    expect(directRecoveryWait(0)).toBe(LAYOUT_REDIAL_MS[0])
    expect(directRecoveryWait(LAYOUT_DIRECT_RECOVERIES - 1)).toBe(LAYOUT_REDIAL_MS[0])
    expect(directRecoveryWait(LAYOUT_DIRECT_RECOVERIES)).toBeNull()
  })
})
