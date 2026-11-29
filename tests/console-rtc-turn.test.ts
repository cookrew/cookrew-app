// THE CONSOLE'S SIDE OF A PUBLIC LINK (path/rtc-stun.ts, rtc-trust.ts,
// rtc-adopt.ts): the Hong Kong node's public STUN server handed to the
// browser's peer, with no credential fetched (the Mac allocates any TURN
// relay); a link the Mac names `turn:<node>` is a TURN plane, one it names
// `direct:stun` a STUN plane, and every other knock is today's.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceIdFor, mintDeviceKey, signWithDevice, type AccountFile } from '../src/main/account-v2'
import { makeRtcBind } from '../src/shared/rtc-bind'
import { boundKnock, readRtcAnswer } from '../src/renderer/src/path/rtc-trust'
import { adoptRtcLink, classifyLinkVia } from '../src/renderer/src/path/rtc-adopt'
import { RELAY_PLANE, type DataPlane } from '../src/renderer/src/data-plane'
import type { RtcLink } from '../src/renderer/src/path/rtc-link'

/** A browser peer that records its configuration and never opens. */
class SilentPeer extends EventTarget {
  iceGatheringState = 'complete'
  connectionState = 'new'
  localDescription = { type: 'offer', sdp: 'v=0\r\n' }
  constructor(readonly config: unknown) {
    super()
  }
  createDataChannel(): EventTarget & { readyState: string; close: () => void } {
    return Object.assign(new EventTarget(), { readyState: 'connecting', close: () => undefined })
  }
  async createOffer(): Promise<{ type: string; sdp: string }> {
    return { type: 'offer', sdp: 'v=0\r\n' }
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(): Promise<void> {}
  close(): void {}
}

describe('boundKnock with ICE servers', () => {
  const machine = () => {
    const keys = mintDeviceKey()
    const deviceId = deviceIdFor(keys.publicKeyJwk)
    const account = { ...keys, deviceId } as unknown as AccountFile
    return { deviceId, signer: { jwk: account.publicKeyJwk, sign: (message: string) => signWithDevice(account, message) } }
  }
  const knockWith = async (ice?: () => Promise<readonly RTCIceServer[] | null>): Promise<unknown> => {
    const mac = machine()
    let config: unknown = undefined
    const knock = boundKnock({
      machineId: mac.deviceId,
      post: async (offerSdp) => readRtcAnswer({ sdp: 'v=0\r\n', bind: makeRtcBind({ device: mac.deviceId, offerSdp, answerSdp: 'v=0\r\n', signer: mac.signer }) }),
      ...(ice ? { ice } : {}),
      link: {
        peer: (given) => {
          config = given
          return new SilentPeer(given) as unknown as RTCPeerConnection
        },
        gatherMs: 10,
        openMs: 30
      }
    })
    await knock.connect()
    return config
  }

  it('hands the browser the node STUN server when one is known', async () => {
    expect(await knockWith(async () => [{ urls: ['stun:relay-hkg.cookrew.dev:3478'] }])).toEqual({ iceServers: [{ urls: ['stun:relay-hkg.cookrew.dev:3478'] }] })
  })

  it('is today: no ICE server with none known, none to be had, or an ask that throws', async () => {
    expect(await knockWith()).toEqual({ iceServers: [] })
    expect(await knockWith(async () => null)).toEqual({ iceServers: [] })
    expect(await knockWith(async () => Promise.reject(new Error('x')))).toEqual({ iceServers: [] })
  })
})

describe('classifyLinkVia', () => {
  it('names a link by the Mac own word: TURN by its node, STUN by direct:stun, LAN and tailnet by address', () => {
    expect(classifyLinkVia('turn:hkg-1')).toBe('turn')
    expect(classifyLinkVia('direct:stun')).toBe('stun')
    expect(classifyLinkVia('192.168.2.40')).toBe('lan')
    expect(classifyLinkVia('100.68.81.64')).toBe('tailnet')
    // A public address is no name for a path: still not adopted.
    expect(classifyLinkVia('47.82.111.228')).toBe('other')
  })
})

describe('adoptRtcLink on a TURN link', () => {
  afterEach(() => vi.restoreAllMocks())
  it('moves the plane onto the link as TURN, carried on the data channel', async () => {
    const adopted: DataPlane[] = []
    const link = { via: 'turn:hkg-1', onClose: () => () => undefined, close: () => undefined, ended: () => null } as unknown as RtcLink
    const row = await adoptRtcLink({
      connect: async () => link,
      plane: () => RELAY_PLANE,
      adopt: (plane) => void adopted.push(plane),
      fallBack: () => undefined,
      setLink: () => undefined,
      classify: classifyLinkVia
    })
    expect(row).toMatchObject({ kind: 'rtc', name: 'turn:hkg-1', outcome: 'answered' })
    expect(adopted).toEqual([{ origin: '', kind: 'turn', transport: 'rtc' }])
  })

  it('moves the plane onto a direct:stun link as STUN, never LAN or TURN', async () => {
    const adopted: DataPlane[] = []
    const link = { via: 'direct:stun', onClose: () => () => undefined, close: () => undefined, ended: () => null } as unknown as RtcLink
    await adoptRtcLink({
      connect: async () => link,
      plane: () => RELAY_PLANE,
      adopt: (plane) => void adopted.push(plane),
      fallBack: () => undefined,
      setLink: () => undefined,
      classify: classifyLinkVia
    })
    expect(adopted).toEqual([{ origin: '', kind: 'stun', transport: 'rtc' }])
  })
})
