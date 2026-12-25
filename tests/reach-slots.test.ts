import { describe, expect, it } from 'vitest'
import { mobileEndpoints } from '../src/main/mobile-endpoints'
import { reachSlots } from '../src/main/reach-slots'
import { reachHostKind } from '../registry/src/v2-reach'

// See postmortem/2026-12-25-new-computer-signed-in-sees-no-other-computer.md
describe('the addresses a reach card carries', () => {
  it('are only ones the registry takes: a VPN or proxy adapter in a public range is left out, and the card with it is not lost', () => {
    const endpoints = mobileEndpoints({ addresses: ['26.88.1.2', '192.168.1.24', '28.0.0.1', '11.4.5.6', '172.20.0.1'], tailnet: null, secure: true, token: null })
    const { lan } = reachSlots(endpoints)
    expect(lan.map((e) => e.host)).toEqual(['192.168.1.24', '172.20.0.1'])
    for (const one of lan) expect(reachHostKind(new URL(one.url).origin)).toBe('lan')
  })

  it('a private IPv6 address stays', () => {
    expect(reachSlots([{ kind: 'other', host: 'fd12:3456::1' }, { kind: 'other', host: '2001:db8::1' }]).lan.map((e) => e.host)).toEqual(['fd12:3456::1'])
  })
})
