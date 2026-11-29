import { networkInterfaces } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classes, Message, methods, RTCPeerConnection, StunProtocol, type Address } from 'werift'
import { candidatesOn, createRtcHost, rtcPairAllowed, rtcPairName } from '../src/main/rtc-peer'
import { readRtcOfferBody } from '../src/shared/rtc-offer-body'

const HK = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }
const LAN = '192.168.2.40'
const TAILNET = '100.68.81.64'
const PUBLIC = '8.7.6.5'
const PREFIX = 'a=candidate:1 1 udp 2130706431'
const STUN_ADDRESS = ['relay-hkg.cookrew.dev', 3478]
const candidateLines = (sdp: string | null) => sdp?.split('\r\n').filter((line) => line.startsWith('a=candidate:')) ?? []

afterEach(() => vi.restoreAllMocks())

describe('direct ICE offer options', () => {
  it('keeps the old shape unless STUN is the requested stage', () => {
    expect(readRtcOfferBody({ sdp: 'v=0', stun: true })).toEqual({ sdp: 'v=0', turn: false, stun: true })
    expect(readRtcOfferBody({ sdp: 'v=0', turn: 1, stun: true })).toEqual({ sdp: 'v=0', turn: false, stun: true })
    expect(readRtcOfferBody({ sdp: 'v=0', stun: true, turn: true })).toEqual({ sdp: 'v=0', turn: true })
    for (const stun of [undefined, false, null, 1, 'true', {}, []]) {
      expect(readRtcOfferBody({ sdp: 'v=0', stun })).toEqual({ sdp: 'v=0', turn: false })
    }
  })
})

describe('answer candidates and selected path', () => {
  it('keeps UDP reflexive candidates only when enabled, public, and backed by a published host socket', () => {
    const valid = `${PREFIX} ${PUBLIC} 50001 typ srflx raddr ${LAN} rport 50000`
    const sdp = [
      'v=0',
      `${PREFIX} ${LAN} 50000 typ host`,
      `${PREFIX} ${TAILNET} 50002 typ host`,
      `${PREFIX} 198.18.0.3 50003 typ host`,
      valid,
      `${PREFIX} 8.7.6.6 50001 typ srflx raddr ${TAILNET} rport 50002`,
      `${PREFIX} 8.7.6.7 50001 typ srflx raddr 198.18.0.3 rport 50003`,
      `${PREFIX} 8.7.6.8 50001 typ srflx raddr ${LAN} rport 50003`,
      `${PREFIX} 8.7.6.9 0 typ srflx raddr ${LAN} rport 50000`,
      `a=candidate:1 1 tcp 2130706431 8.7.6.10 50001 typ srflx raddr ${LAN} rport 50000`,
      ...['0.1.2.3', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.11.1', '172.31.0.1', '192.0.2.1', '192.168.0.1', '198.19.1.1', '198.51.100.1', '203.0.113.1', '224.0.0.251', '240.0.0.1', '::ffff:8.7.6.5'].map(
        (ip) => `${PREFIX} ${ip} 50001 typ srflx raddr ${LAN} rport 50000`
      )
    ].join('\r\n')
    expect(candidateLines(candidatesOn(sdp, [LAN, TAILNET])).map((line) => line.split(' ')[4])).toEqual([LAN, TAILNET])
    const lines = candidateLines(candidatesOn(sdp, [LAN, TAILNET], { stun: true }))
    expect(lines.map((line) => line.split(' ')[4])).toEqual([LAN, TAILNET, PUBLIC, '8.7.6.6'])
    expect(Number(lines[1].split(' ')[3])).toBeGreaterThan(Number(lines[2].split(' ')[3]))
  })

  it('only permits public reflexive peers and classifies a public connection without either address', () => {
    const localCandidate = { type: 'host', host: LAN }
    const via = (type: string, host: string) => ({ localCandidate, remoteCandidate: { type, host } })
    for (const type of ['host', 'srflx', 'prflx']) {
      const pair = via(type, PUBLIC)
      expect(rtcPairAllowed(pair, [LAN], false, false)).toBe(false)
      expect(rtcPairAllowed(pair, [LAN], false, true)).toBe(true)
      expect(rtcPairName(pair, null)).toBe('direct:stun')
    }
    expect(rtcPairAllowed(via('srflx', '10.0.0.1'), [LAN], true, true)).toBe(false)
    expect(rtcPairAllowed(via('relay', PUBLIC), [LAN], true, true)).toBe(false)
    expect(rtcPairAllowed(via('host', '169.254.11.1'), [LAN], true, true)).toBe(false)
    expect(rtcPairAllowed(via('prflx', '192.168.2.41'), [LAN], false, false)).toBe(true)
    expect(rtcPairName(via('prflx', '192.168.2.41'), null)).toBe(LAN)
    expect(rtcPairName({ localCandidate: { type: 'srflx', host: PUBLIC }, remoteCandidate: { type: 'host', host: LAN } }, null)).toBe('direct:stun')
    expect(rtcPairName({ localCandidate: { type: 'relay', host: PUBLIC }, remoteCandidate: { type: 'srflx', host: PUBLIC } }, HK.id)).toBe('turn:hkg-1')
  })
})

const makePhoneOffer = async () => {
  const phone = new RTCPeerConnection({ iceServers: [], iceAdditionalHostAddresses: ['127.0.0.1'], iceUseIpv4: false, iceUseIpv6: false })
  phone.createDataChannel('cookrew-probe')
  for (const transport of phone.iceTransports) transport.connection.stunServer = undefined
  await phone.setLocalDescription(await phone.createOffer())
  return phone
}

const mockStun = () => {
  const bound: Array<{ from: Address; to: Address }> = []
  const request = StunProtocol.prototype.request
  vi.spyOn(StunProtocol.prototype, 'request').mockImplementation(function (this: StunProtocol, message, to, key, options, onSend) {
    if (key || message.messageMethod !== methods.BINDING) return request.call(this, message, to, key, options, onSend)
    bound.push({ from: this.getExtraInfo(), to })
    const mapped = new Message(methods.BINDING, classes.RESPONSE, message.transactionId)
    mapped.setAttribute('XOR-MAPPED-ADDRESS', [PUBLIC, 51000])
    return Promise.resolve([mapped, to])
  })
  return bound
}

describe('werift host gathering', () => {
  it('sends only Hong Kong STUN from each published IPv4 socket and requests no TURN credentials', async () => {
    const phone = await makePhoneOffer()
    const addr = Object.values(networkInterfaces()).flat().find((item) => item?.family === 'IPv4' && !item.internal)?.address
    const published = addr ? ['127.0.0.1', addr] : ['127.0.0.1']
    const bound = mockStun()
    const turn = vi.fn(async () => null)
    const host = createRtcHost({ hosts: () => published, deviceId: () => 'mac-1', heldRelayNodes: () => [HK], turn })
    try {
      const answer = await host.answer(phone.localDescription!.sdp, { stun: true })
      expect(candidateLines(answer).filter((line) => line.includes('typ srflx'))).toHaveLength(published.length)
      expect(bound.map(({ from }) => from[0]).sort()).toEqual([...published].sort())
      for (const { from, to } of bound) {
        expect(to).toEqual(STUN_ADDRESS)
        expect(answer).toContain(`typ srflx raddr ${from[0]} rport ${from[1]}`)
      }
      expect(turn).not.toHaveBeenCalled()
    } finally {
      host.close()
      await phone.close()
    }
  })

  it('uses no STUN with no held node, an inexact node, an ordinary offer, or a TURN request', async () => {
    const phone = await makePhoneOffer()
    const bound = mockStun()
    const turn = vi.fn(async () => null)
    const cases = [
      { nodes: [], options: { stun: true } },
      { nodes: [{ ...HK, id: 'pdx-1' }], options: { stun: true } },
      { nodes: [{ ...HK, origin: `${HK.origin}:443` }], options: { stun: true } },
      { nodes: [{ ...HK, origin: `${HK.origin}/` }], options: { stun: true } },
      { nodes: [HK], options: {} },
      { nodes: [HK], options: { stun: true, turn: true } }
    ]
    try {
      for (const { nodes, options } of cases) {
        const host = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'mac-1', heldRelayNodes: () => nodes, turn })
        try {
          const answer = await host.answer(phone.localDescription!.sdp, options)
          expect(answer).toContain('127.0.0.1')
          expect(candidateLines(answer).some((line) => line.includes('typ srflx'))).toBe(false)
        } finally {
          host.close()
        }
      }
      expect(bound).toEqual([])
      expect(turn).toHaveBeenCalledTimes(1)
    } finally {
      await phone.close()
    }
  })
})
