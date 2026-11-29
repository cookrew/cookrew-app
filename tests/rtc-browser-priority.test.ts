// THE BROWSER'S HALF OF THE PATH PRIORITY (2026-11-29): direct (LAN/tailnet,
// or the public STUN path at the Hong Kong node) → HK TURN → HTTPS. The pieces
// the companion composes: the opt-out flag, the public STUN servers and when
// they apply, the first and second offer bodies, the `direct:stun` path's own
// word everywhere, and the health gate that replaced the latency comparator.
// The whole knocks are in companion-rtc-trust.test.ts.
import { afterEach, describe, expect, it } from 'vitest'
import { RTC_TURN_FLAG, applyRtcTurnParam, rtcTurnEnabled } from '../src/renderer/src/path/rtc-turn-flag'
import { HK_STUN_NODE, HK_STUN_SERVERS, publicStunFor } from '../src/renderer/src/path/rtc-stun'
import { configureRelayNodes, noteRelayNodes, relayNodeAdvertised, resetRelayNodesForTests } from '../src/renderer/src/path/relay-node-book'
import { rtcOfferBodyFor } from '../src/renderer/src/path/rtc-offer'
import { adoptRtcLink, classifyLinkVia } from '../src/renderer/src/path/rtc-adopt'
import { LINK_NO_PONG, checkLinkHealth } from '../src/renderer/src/path/link-health'
import { RELAY_PLANE, type DataPlane } from '../src/renderer/src/data-plane'
import type { RtcLink } from '../src/renderer/src/path/rtc-link'
import { pathBadgeView, planeWordOf } from '../src/shared/path-badge'
import { CAST_LINES } from '../src/shared/cast-stats'
import type { StoredPathReport } from '../src/shared/path-report'
import { readPathReport } from '../src/main/path-reports'
import { summarizePathReports } from '../src/main/path-report-summary'

const MACHINE = '73d06a99-f0c9-8ba2-b6c0-5a6aeda3a09b'
const HK = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }
const OREGON = { id: 'pdx-1', origin: 'https://relay-pdx.cookrew.dev' }
const passes = { get: async () => null, drop: () => undefined, clear: () => undefined }

const memory = (seed: Record<string, string> = {}) => {
  const held = new Map(Object.entries(seed))
  return {
    held,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key)
  }
}
const throwing = {
  getItem: (): string | null => {
    throw new Error('denied')
  },
  setItem: (): void => {
    throw new Error('denied')
  },
  removeItem: (): void => {
    throw new Error('denied')
  }
}

describe('the STUN/TURN switch (localStorage cookrew.rtcTurn)', () => {
  it('is on by default, off only for an explicit "0"', () => {
    expect(rtcTurnEnabled(memory())).toBe(true)
    expect(rtcTurnEnabled(memory({ [RTC_TURN_FLAG]: '1' }))).toBe(true)
    expect(rtcTurnEnabled(memory({ [RTC_TURN_FLAG]: '0' }))).toBe(false)
  })

  it('is off when storage is blocked or absent: an opt-out it cannot read is not overridden', () => {
    expect(rtcTurnEnabled(throwing)).toBe(false)
    expect(rtcTurnEnabled(null)).toBe(false)
  })

  it('?rtc-turn=0 persists the opt-out, and ?rtc-turn=1 re-enables it', () => {
    const store = memory()
    expect(applyRtcTurnParam('?a=1&rtc-turn=0', store)).toBe('?a=1')
    expect(store.held.get(RTC_TURN_FLAG)).toBe('0')
    expect(rtcTurnEnabled(store)).toBe(false)
    expect(applyRtcTurnParam('?rtc-turn=1', store)).toBe('')
    expect(rtcTurnEnabled(store)).toBe(true)
  })

  it('leaves the switch as it was for another value or blocked storage', () => {
    const store = memory({ [RTC_TURN_FLAG]: '0' })
    expect(applyRtcTurnParam('?rtc-turn=yes', store)).toBe('')
    expect(rtcTurnEnabled(store)).toBe(false)
    expect(applyRtcTurnParam('?rtc-turn=1', throwing)).toBe('')
  })
})

describe('the public STUN path', () => {
  afterEach(() => resetRelayNodesForTests())
  const advertise = (nodes: readonly { id: string; origin: string }[], allowed = [HK.origin, OREGON.origin]): void => {
    configureRelayNodes({ allowedOrigins: allowed, passes })
    noteRelayNodes([{ id: MACHINE, nodes }])
  }

  it('is the Hong Kong node, by its exact id and origin, at a public STUN server with no credential', () => {
    expect(HK_STUN_NODE).toEqual(HK)
    expect(HK_STUN_SERVERS).toEqual([{ urls: 'stun:relay-hkg.cookrew.dev:3478' }])
    expect(HK_STUN_SERVERS.every((server) => !('credential' in server) && !('username' in server))).toBe(true)
  })

  it('applies when hkg-1 is advertised anywhere in the row, at its exact origin and on the page allow-list', () => {
    advertise([OREGON, HK])
    expect(relayNodeAdvertised(MACHINE, HK)).toBe(true)
    expect(relayNodeAdvertised(MACHINE.toUpperCase(), HK)).toBe(true)
    expect(publicStunFor(MACHINE, () => true)).toEqual(HK_STUN_SERVERS)
  })

  it('does not apply opted out, without a machine, or for a node that is not exactly hkg-1 at relay-hkg', () => {
    advertise([HK])
    expect(publicStunFor(MACHINE, () => false)).toBeNull()
    expect(publicStunFor(null, () => true)).toBeNull()
    advertise([{ ...HK, origin: OREGON.origin }, { ...OREGON, origin: HK.origin }])
    expect(publicStunFor(MACHINE, () => true)).toBeNull()
    advertise([HK], [OREGON.origin])
    expect(publicStunFor(MACHINE, () => true)).toBeNull()
    advertise([])
    expect(publicStunFor(MACHINE, () => true)).toBeNull()
    configureRelayNodes(null)
    expect(publicStunFor(MACHINE, () => true)).toBeNull()
  })
})

describe('the offer bodies', () => {
  it('first knock: stun only when the STUN path applies; TURN never', () => {
    expect(rtcOfferBodyFor('v=0', {})).toEqual({ sdp: 'v=0' })
    expect(rtcOfferBodyFor('v=0', { stun: true })).toEqual({ sdp: 'v=0', stun: true })
  })

  it('second knock: turn wins over stun', () => {
    expect(rtcOfferBodyFor('v=0', { turn: true, stun: true })).toEqual({ sdp: 'v=0', turn: true })
    expect(rtcOfferBodyFor('v=0', { turn: true })).toEqual({ sdp: 'v=0', turn: true })
  })
})

describe('the direct:stun path has a word of its own', () => {
  it('is classified as stun, never LAN, tailnet or TURN', () => {
    expect(classifyLinkVia('direct:stun')).toBe('stun')
    expect(classifyLinkVia('direct:lan')).toBe('other')
    expect(classifyLinkVia('turn:hkg-1')).toBe('turn')
  })

  it('reads STUN on the badge, with its own sentence', () => {
    expect(planeWordOf('stun')).toBe('STUN')
    const view = pathBadgeView({ origin: 'https://cookrew.dev', link: 'live', relayed: true, plane: 'STUN' })
    expect(view.word).toBe('STUN')
    expect(view.sentence).toMatch(/public internet/i)
    expect(view.sentence).not.toMatch(/Wi-Fi|tailnet|relay node/i)
  })

  it('is kept by the Mac reading a path report, and counted under STUN', () => {
    const report = readPathReport({ plane: 'STUN', permission: 'unsupported', browser: 'Safari 26', attempts: [] }, 1)
    expect(report?.plane).toBe('STUN')
    expect(summarizePathReports([{ ...report!, receivedAt: 1 } as StoredPathReport])[0]).toMatchObject({ plane: 'STUN' })
  })

  it('has its own cast-stats line', () => {
    expect(CAST_LINES).toContain('stun')
  })
})

describe('the health gate (no latency comparator)', () => {
  it('passes a link that pongs however slow, and refuses one that never pongs', async () => {
    expect(await checkLinkHealth({ sampleRtt: async () => 900 })).toEqual({ ok: true, p50: 900 })
    expect(await checkLinkHealth({ sampleRtt: async () => null })).toEqual({ ok: false, why: LINK_NO_PONG })
    expect(await checkLinkHealth({ sampleRtt: async () => Promise.reject(new Error('x')) })).toEqual({ ok: false, why: LINK_NO_PONG })
  })

  const adoptWith = async (via: string, p50: number | null) => {
    const adopted: DataPlane[] = []
    const closed: string[] = []
    const asked: string[] = []
    const link = {
      via,
      sampleRtt: async () => p50,
      onClose: () => () => undefined,
      close: (reason?: string) => void closed.push(reason ?? ''),
      ended: () => null
    } as unknown as RtcLink
    const row = await adoptRtcLink({
      connect: async () => link,
      plane: () => RELAY_PLANE,
      adopt: (plane) => void adopted.push(plane),
      fallBack: () => undefined,
      setLink: () => undefined,
      classify: classifyLinkVia,
      healthGate: async (one) => {
        asked.push(one.via)
        return checkLinkHealth(one)
      }
    })
    return { row, adopted, closed, asked }
  }

  it('adopts a responsive STUN or TURN link as its own plane', async () => {
    expect((await adoptWith('direct:stun', 400)).adopted).toEqual([{ origin: '', kind: 'stun', transport: 'rtc' }])
    expect((await adoptWith('turn:hkg-1', 489)).adopted).toEqual([{ origin: '', kind: 'turn', transport: 'rtc' }])
  })

  it('closes a public link with no pong, and the row says why', async () => {
    const { row, adopted, closed } = await adoptWith('direct:stun', null)
    expect(adopted).toEqual([])
    expect(closed).toEqual([LINK_NO_PONG])
    expect(row).toMatchObject({ outcome: 'answered', name: `direct:stun: ${LINK_NO_PONG}` })
  })

  it('does not hold a LAN link to the gate (the Mac answered on this Wi-Fi)', async () => {
    const { adopted, asked } = await adoptWith('192.168.2.40', null)
    expect(asked).toEqual([])
    expect(adopted).toEqual([{ origin: '', kind: 'lan', transport: 'rtc' }])
  })
})
