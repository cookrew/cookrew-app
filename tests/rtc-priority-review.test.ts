// THREE FAIL-SAFE EDGES THE SECURITY REVIEW OF THE DEFAULT ROUTE FOUND (2026-11-29).
import { afterEach, describe, expect, it } from 'vitest'
import type { RTCPeerConnection } from 'werift'
import { quietDefaultStun } from '../src/main/rtc-gather'
import { publicPeersFor } from '../src/main/rtc-peer'
import { RTC_TURN_FLAG, applyRtcTurnParam, forgetPageOptOut, rtcTurnEnabled } from '../src/renderer/src/path/rtc-turn-flag'

const pcWith = (connections: unknown[]): RTCPeerConnection =>
  ({ iceTransports: connections.map((connection) => ({ connection })) }) as unknown as RTCPeerConnection

describe('public peers follow what the answer got, not what the offer asked for', () => {
  it('a TURN knock that got no TURN and no STUN checks no public address', () => {
    expect(publicPeersFor(null, null)).toBe(false)
  })

  it('a granted TURN server or the trusted STUN server allows them', () => {
    expect(publicPeersFor({ node: 'hkg-1', iceServers: [] }, null)).toBe(true)
    expect(publicPeersFor(null, ['relay-hkg.cookrew.dev', 3478])).toBe(true)
  })
})

describe('werift picks no STUN server of its own, or there is no answer', () => {
  it('clears the fallback on every connection and says so', () => {
    const one = { stunServer: ['stun.l.google.com', 19302] }
    const two = { stunServer: ['stun.l.google.com', 19302] }
    expect(quietDefaultStun(pcWith([one, two]))).toBe(true)
    expect(one.stunServer).toBeUndefined()
    expect(two.stunServer).toBeUndefined()
  })

  it('is false when werift moved the field, or there is no connection to quiet', () => {
    expect(quietDefaultStun(pcWith([{ stunServer: ['x', 1] }, { renamed: ['x', 1] }]))).toBe(false)
    expect(quietDefaultStun(pcWith([]))).toBe(false)
    expect(quietDefaultStun({ get iceTransports(): never { throw new Error('moved') } } as unknown as RTCPeerConnection)).toBe(false)
  })
})

describe('?rtc-turn=0 holds for the page even when storage will not take it', () => {
  afterEach(() => forgetPageOptOut())

  const refusing = { getItem: (): string | null => null, setItem: (): void => { throw new Error('quota') } }

  it('a refused write still turns it off here', () => {
    expect(applyRtcTurnParam('?rtc-turn=0', refusing)).toBe('')
    expect(rtcTurnEnabled(refusing)).toBe(false)
  })

  it('a stored 0 stays off, and ?rtc-turn=1 that is stored turns it back on', () => {
    const held = new Map<string, string>()
    const store = { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value) }
    applyRtcTurnParam('?rtc-turn=0', store)
    expect(held.get(RTC_TURN_FLAG)).toBe('0')
    expect(rtcTurnEnabled(store)).toBe(false)
    applyRtcTurnParam('?rtc-turn=1', store)
    expect(rtcTurnEnabled(store)).toBe(true)
  })
})
