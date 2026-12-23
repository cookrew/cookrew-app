import { describe, expect, it } from 'vitest'
import {
  cutVersionPin
} from '../src/shared/version-pin'

/**
 * S1c — THE PIN'S IDENTITY IS ITS CONTENT, NOT ITS NUMBER.
 *
 * `nextVersion` is highest+1 over LOCAL records, so two machines offline both
 * cut "V2" with different content. These pin the property that saves a session
 * from that: identity is the content id, and two offline "V2"s are a DETECTED
 * collision rather than a silent substitution.
 */

describe('cutVersionPin / cutTeamVersion carry the content id through', () => {
  it('stores a pinId when given one, and omits it when not (presence question)', () => {
    const withId = cutVersionPin([], { atIndex: 1, scrollLine: 0, cutAt: 0, pinId: 'sha256:x' })
    const without = cutVersionPin([], { atIndex: 1, scrollLine: 0, cutAt: 0 })
    expect(withId.pinId).toBe('sha256:x')
    expect('pinId' in without).toBe(false)
  })

})

