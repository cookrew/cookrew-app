// THE MAC'S WEBRTC END WITH A RELAY NODE'S TURN SERVER (main/rtc-peer.ts):
// the relay candidate is offered and checked from, nothing else new is, and
// without credentials the answer is exactly today's.
import { describe, expect, it } from 'vitest'
import { RTCPeerConnection } from 'werift'
import { candidatesOn, createRtcHost, rtcPairAllowed, rtcPeerConfig, turnVia, type RtcTurnServers } from '../src/main/rtc-peer'

const SDP = [
  'v=0',
  'a=candidate:1 1 udp 2130706431 192.168.2.40 50000 typ host',
  'a=candidate:2 1 udp 1694498815 203.0.113.9 50001 typ srflx raddr 192.168.2.40 rport 50000',
  'a=candidate:3 1 udp 16777215 47.82.111.228 61000 typ relay raddr 203.0.113.9 rport 50002',
  'a=end-of-candidates'
].join('\r\n')

const TURN: RtcTurnServers = {
  node: 'hkg-1',
  iceServers: [{ urls: ['turn:relay-hkg.cookrew.dev:3478?transport=udp'], username: '1764400000:tag', credential: 'cred' }]
}

const candidates = (sdp: string): string[] => sdp.split('\r\n').filter((line) => line.startsWith('a=candidate:'))
const priority = (line: string): number => Number(line.split(' ')[3])

describe('candidatesOn with a TURN server', () => {
  it('offers the relay candidate last, and never the Mac public address it was mapped from', () => {
    const lines = candidates(candidatesOn(SDP, ['192.168.2.40'], { relay: true }))
    expect(lines.map((line) => line.split(' ')[4])).toEqual(['192.168.2.40', '47.82.111.228'])
    expect(priority(lines[0])).toBeGreaterThan(priority(lines[1]))
    expect(lines[1]).toContain('typ relay raddr 0.0.0.0 rport 0')
    expect(lines.join('\n')).not.toContain('203.0.113.9')
  })

  it('offers no relay candidate without TURN, and a srflx never', () => {
    const lines = candidates(candidatesOn(SDP, ['192.168.2.40', '203.0.113.9']))
    expect(lines.map((line) => line.split(' ')[4])).toEqual(['192.168.2.40'])
  })
})

describe('rtcPairAllowed', () => {
  const pair = (local: { type: string; host: string }, remote = 'host') => ({ localCandidate: local, remoteCandidate: { type: remote } })
  it('checks from the published hosts, as today', () => {
    expect(rtcPairAllowed(pair({ type: 'host', host: '192.168.2.40' }), ['192.168.2.40'], false)).toBe(true)
    expect(rtcPairAllowed(pair({ type: 'host', host: '198.18.0.1' }), ['192.168.2.40'], true)).toBe(false)
  })
  it('checks from the relay candidate only when this answer has TURN', () => {
    expect(rtcPairAllowed(pair({ type: 'relay', host: '47.82.111.228' }, 'srflx'), ['192.168.2.40'], true)).toBe(true)
    expect(rtcPairAllowed(pair({ type: 'relay', host: '47.82.111.228' }, 'prflx'), ['192.168.2.40'], true)).toBe(true)
    expect(rtcPairAllowed(pair({ type: 'relay', host: '47.82.111.228' }), ['192.168.2.40'], false)).toBe(false)
  })
  it('refuses a local srflx, and any pair to the phone relay candidate (it would be named LAN and ride a TURN)', () => {
    expect(rtcPairAllowed(pair({ type: 'srflx', host: '192.168.2.40' }), ['192.168.2.40'], true)).toBe(false)
    expect(rtcPairAllowed(pair({ type: 'host', host: '192.168.2.40' }, 'relay'), ['192.168.2.40'], true)).toBe(false)
    expect(rtcPairAllowed(pair({ type: 'relay', host: '47.82.111.228' }, 'relay'), ['192.168.2.40'], true)).toBe(false)
  })
})

describe('rtcPeerConfig', () => {
  it('has no ICE server without TURN, and exactly the TURN server with it', () => {
    expect(rtcPeerConfig(['192.168.2.40'], null).iceServers).toEqual([])
    expect(rtcPeerConfig(['192.168.2.40'], TURN).iceServers).toEqual([
      { urls: ['turn:relay-hkg.cookrew.dev:3478?transport=udp'], username: '1764400000:tag', credential: 'cred' }
    ])
    expect(rtcPeerConfig(['192.168.2.40'], TURN).iceAdditionalHostAddresses).toEqual(['192.168.2.40'])
  })

  it('names a relayed link by its node, never an address', () => {
    expect(turnVia('hkg-1')).toBe('turn:hkg-1')
  })
})

const offer = async (): Promise<{ phone: RTCPeerConnection; sdp: string }> => {
  const phone = new RTCPeerConnection({ iceServers: [], iceAdditionalHostAddresses: ['127.0.0.1'], iceUseIpv6: false })
  phone.createDataChannel('cookrew-probe')
  await phone.setLocalDescription(await phone.createOffer())
  await new Promise((resolve) => setTimeout(resolve, 300))
  return { phone, sdp: phone.localDescription!.sdp }
}

describe('createRtcHost with TURN', () => {
  it('answers on the hosts as today when credentials cannot be had', async () => {
    const { phone, sdp } = await offer()
    const host = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'mac-1', turn: async () => null })
    const answer = await host.answer(sdp, { turn: true })
    expect(answer).toContain('127.0.0.1')
    expect(answer).not.toContain('typ relay')
    await phone.close()
    host.close()
  }, 15000)

  it('answers as today when asking for credentials throws, or hangs past the wait', async () => {
    const { phone, sdp } = await offer()
    const thrown = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'mac-1', turn: async () => Promise.reject(new Error('x')) })
    expect(await thrown.answer(sdp, { turn: true })).toContain('127.0.0.1')
    thrown.close()
    const hung = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'mac-1', turn: () => new Promise(() => undefined), turnWaitMs: 50 })
    const started = Date.now()
    expect(await hung.answer(sdp, { turn: true })).toContain('127.0.0.1')
    expect(Date.now() - started).toBeLessThan(5000)
    hung.close()
    await phone.close()
  }, 15000)

  it('with no published host, answers only when TURN gave it a relay candidate', async () => {
    const { phone, sdp } = await offer()
    expect(await createRtcHost({ hosts: () => [], deviceId: () => 'm', turn: async () => null }).answer(sdp, { turn: true })).toBeNull()
    // A TURN server nobody answers at: no relay candidate, so no answer at all.
    const dead: RtcTurnServers = { node: 'hkg-1', iceServers: [{ urls: ['turn:127.0.0.1:9?transport=udp'], username: 'u', credential: 'c' }] }
    const host = createRtcHost({ hosts: () => [], deviceId: () => 'm', turn: async () => dead, turnGatherMs: 500 })
    expect(await host.answer(sdp, { turn: true })).toBeNull()
    expect(host.open()).toBe(0)
    await phone.close()
    host.close()
  }, 15000)
})
