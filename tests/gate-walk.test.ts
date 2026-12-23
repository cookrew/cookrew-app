import { describe, expect, it } from 'vitest'
import {
  gateDoorFor
} from '../src/shared/gate-walk'

/**
 * THE SHEET IS A PICTURE OF THE PROTOCOL (R28).
 *
 * These tests pin the one property the whole ruling rests on: the rail the user
 * sees is DERIVED from the gate's order, so it cannot draw a step the gate does
 * not demand nor hide one it does. The component is a projection of this model,
 * so proving the model here proves the sheet cannot lie about the gate — without
 * a DOM.
 */

describe('gateDoorFor — listed or not is the whole decision', () => {
  it('a published name the directory answers for takes the install walk', () => {
    expect(gateDoorFor({ door: '@drej/alpha' }, { listed: true })).toBe('install')
  })

  it('a dialled address is DIRECT — there is no name for a registry to know', () => {
    expect(gateDoorFor({}, { listed: false })).toBe('direct')
    expect(gateDoorFor({ door: undefined }, { listed: true })).toBe('direct')
    expect(gateDoorFor({ door: '' }, { listed: true })).toBe('direct')
  })

  it('a name the directory does not answer for is DIRECT, never install', () => {
    expect(gateDoorFor({ door: '@drej/alpha' }, { listed: false })).toBe('direct')
    expect(gateDoorFor({ door: '@drej/alpha' }, null)).toBe('direct')
  })
})

