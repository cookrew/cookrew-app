// WHICH LINE A CARD'S LAYOUT STREAM MAY TRAVEL (layout/layout-line-rule.ts), as the phone decides it per card.
//
// Proven on the installed 0.7.13, 2026-12-06: the plane said `rtc` while the direct link had just died, so the run
// dialled the dead line and the badge said "Couldn't connect". The rule reads the LINK, not the plane's word, and
// on the relay it never dials unsealed: the layout list is the page's text (layout/layout-line.ts).
import { describe, expect, it } from 'vitest'
import {
  decideLayoutLine,
  layoutLineAllowed,
  layoutLineFactsFrom,
  type LayoutLineInput
} from '../src/renderer/src/layout/layout-line-rule'

const RELAY_BASE = 'https://relay.test/api/m/one'

const facts = (over: Partial<LayoutLineInput> = {}) =>
  layoutLineFactsFrom({ transport: undefined, rtcLive: false, origin: '', base: RELAY_BASE, seal: 'sealed', ...over })

describe('the only-sealed-on-the-relay rule stays', () => {
  it('lets the direct link, the LAN, or a sealed session through; never the plain relay line', () => {
    expect(layoutLineAllowed(facts({ transport: 'rtc', rtcLive: true, seal: 'no-code' }))).toBe(true)
    expect(layoutLineAllowed(facts({ origin: 'https://mac.lan:8639', seal: 'no-code' }))).toBe(true)
    expect(layoutLineAllowed(facts({ seal: 'sealed' }))).toBe(true)
    expect(layoutLineAllowed(facts({ seal: 'no-code' }))).toBe(false)
    expect(layoutLineAllowed(facts({ seal: 'old-mac' }))).toBe(false)
    expect(layoutLineAllowed(facts({ seal: 'undecided' }))).toBe(false)
  })
})

describe('a dead direct link is not a direct line', () => {
  it('reads the link that is open, not the plane that says rtc: a closed link falls to the relay', () => {
    const dead = facts({ transport: 'rtc', rtcLive: false, seal: 'sealed' })
    expect(dead.rtc).toBe(false)
    expect(dead.relay).toBe(true)
    expect(decideLayoutLine(dead)).toBe('relay')
  })

  it('falls to the sealed relay when there is a session, and to unsealed when there is not', () => {
    const base = { transport: 'rtc' as const, rtcLive: false }
    expect(decideLayoutLine(facts({ ...base, seal: 'sealed' }))).toBe('relay')
    expect(decideLayoutLine(facts({ ...base, seal: 'no-code' }))).toBe('unsealed')
    expect(decideLayoutLine(facts({ ...base, seal: 'old-mac' }))).toBe('unsealed')
  })

  it('waits for the seal question instead of misreading a momentarily missing session as not sealed', () => {
    expect(decideLayoutLine(facts({ seal: 'undecided' }))).toBe('wait-seal')
  })
})

describe('which line is dialled', () => {
  it('the direct link only while it is open; the page’s own address is no relay at all', () => {
    expect(decideLayoutLine(facts({ transport: 'rtc', rtcLive: true, seal: 'no-code' }))).toBe('rtc')
    expect(decideLayoutLine(facts({ origin: 'https://mac.lan:8639', seal: 'no-code' }))).toBe('direct')
    expect(decideLayoutLine(facts({ base: '', origin: '', seal: 'no-code' }))).toBe('direct')
  })

  it('keeps the seal standing only on the relay: a direct or own-page line has no sealed question', () => {
    expect(facts({ transport: 'rtc', rtcLive: true, seal: 'undecided' }).seal).toBe('no-code')
    expect(facts({ origin: 'https://mac.lan:8639', seal: 'undecided' }).seal).toBe('no-code')
    expect(facts({ seal: 'undecided' }).seal).toBe('undecided')
  })
})
