// THE CONSOLE'S SIDE OF A TURN-RELAYED LINK (path/rtc-turn.ts, rtc-trust.ts,
// rtc-adopt.ts): STUN from the machine's node only when the console knows it,
// asked on a caller pass, handed to the browser's peer; a link the Mac names
// `turn:<node>` is a TURN plane, and every other knock is today's.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceIdFor, mintDeviceKey, signWithDevice, type AccountFile } from '../src/main/account-v2'
import { makeRtcBind } from '../src/shared/rtc-bind'
import { createConsoleTurn } from '../src/renderer/src/path/rtc-turn'
import { boundKnock, readRtcAnswer } from '../src/renderer/src/path/rtc-trust'
import { adoptRtcLink, classifyLinkVia } from '../src/renderer/src/path/rtc-adopt'
import { RELAY_PLANE, type DataPlane } from '../src/renderer/src/data-plane'
import type { CallerPasses } from '../src/renderer/src/path/relay-caller-pass'
import type { RtcLink } from '../src/renderer/src/path/rtc-link'

const MACHINE = 'a'.repeat(64)
const NODE = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }
const GRANT = {
  iceServers: [
    {
      urls: ['stun:relay-hkg.cookrew.dev:3478', 'turn:relay-hkg.cookrew.dev:3478?transport=udp', 'turns:relay-hkg.cookrew.dev:5349?transport=tcp'],
      username: '1764400000:tag',
      credential: 'cred'
    }
  ],
  ttlSeconds: 900
}

const passes = (token: string | null): CallerPasses & { dropped: string[]; asked: number } => {
  const dropped: string[] = []
  const box = {
    dropped,
    asked: 0,
    get: async () => {
      box.asked += 1
      return token
    },
    drop: (node: string, pass: string) => void dropped.push(`${node}/${pass}`),
    clear: () => undefined
  }
  return box
}

describe('createConsoleTurn', () => {
  it('asks nothing for a machine with no node the console knows', async () => {
    const http = vi.fn()
    const turn = createConsoleTurn({ enabled: () => true, nodeFor: () => null, http })
    expect(turn.known(MACHINE)).toBe(false)
    expect(await turn.iceServers(MACHINE)).toBeNull()
    expect(await turn.iceServers(null)).toBeNull()
    expect(http).not.toHaveBeenCalled()
  })

  it('asks the node on the caller pass, with no cookie, and hands the browser STUN only', async () => {
    const box = passes('claims.sig')
    const calls: { url: string; init: RequestInit }[] = []
    const turn = createConsoleTurn({
      enabled: () => true,
      nodeFor: () => ({ node: NODE, passes: box }),
      http: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} })
        return new Response(JSON.stringify(GRANT), { status: 200 })
      }
    })
    expect(turn.known(MACHINE)).toBe(true)
    expect(await turn.iceServers(MACHINE)).toEqual([{ urls: ['stun:relay-hkg.cookrew.dev:3478'] }])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://relay-hkg.cookrew.dev/v1/turn')
    expect(calls[0].init).toMatchObject({ method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error' })
    expect(calls[0].init.headers).toEqual({ 'x-cookrew-session': 'claims.sig' })
    // Cached: the next knock asks nothing.
    await turn.iceServers(MACHINE)
    expect(calls).toHaveLength(1)
  })

  it('is nothing with no pass, and lets go of one the node refuses', async () => {
    const none = createConsoleTurn({ enabled: () => true, nodeFor: () => ({ node: NODE, passes: passes(null) }), http: vi.fn() })
    expect(await none.iceServers(MACHINE)).toBeNull()
    const box = passes('claims.sig')
    const refused = createConsoleTurn({ enabled: () => true, nodeFor: () => ({ node: NODE, passes: box }), http: async () => new Response('{}', { status: 401 }) })
    expect(await refused.iceServers(MACHINE)).toBeNull()
    expect(box.dropped).toEqual(['hkg-1/claims.sig'])
  })
})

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
  it('names a link by the Mac own word: TURN by its node, LAN and tailnet by address', () => {
    expect(classifyLinkVia('turn:hkg-1')).toBe('turn')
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
})
