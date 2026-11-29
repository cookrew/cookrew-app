// A TURN ALLOCATION IS GIVEN BACK, AND FEW ARE HELD (main/rtc-turn-release.ts,
// main/rtc-peer.ts): werift's close leaves an allocation on coturn for its
// whole lifetime, against the account's user-quota and the node's total-quota.
// So a peer that ends sends Refresh LIFETIME 0, a Mac holds at most a couple
// of TURN answers at once, and an offer that is not off-LAN allocates nothing.
import { describe, expect, it, vi } from 'vitest'
import { classes, methods, RTCPeerConnection, type Message } from 'werift'
import { releaseTurnAllocations } from '../src/main/rtc-turn-release'
import { createRtcHost, type RtcTurnServers } from '../src/main/rtc-peer'

const fakeTurn = (answer: () => Promise<unknown> = async () => [{}, ['1.2.3.4', 3478]]) => {
  const sent: Message[] = []
  let stopped = 0
  return {
    sent,
    stopped: () => stopped,
    client: {
      server: ['relay-hkg.cookrew.dev', 3478],
      refreshHandle: { resolve: () => void (stopped += 1) },
      requestWithRetry: async (request: Message) => {
        sent.push(request)
        return answer()
      }
    }
  }
}
const pcWith = (protocols: unknown[]): unknown => ({ iceTransports: [{ connection: { protocols } }] })

describe('releaseTurnAllocations', () => {
  it('sends Refresh with LIFETIME 0 to each TURN client, and stops its refresh loop', async () => {
    const turn = fakeTurn()
    expect(await releaseTurnAllocations(pcWith([{ turn: turn.client }, { localIp: '127.0.0.1' }]))).toBe(1)
    expect(turn.sent).toHaveLength(1)
    expect(turn.sent[0].messageMethod).toBe(methods.REFRESH)
    expect(turn.sent[0].messageClass).toBe(classes.REQUEST)
    expect(turn.sent[0].getAttributeValue('LIFETIME')).toBe(0)
    expect(turn.stopped()).toBe(1)
  })

  it('gives up on a node that does not answer, within its wait, and never throws', async () => {
    const hung = fakeTurn(() => new Promise(() => undefined))
    const started = Date.now()
    expect(await releaseTurnAllocations(pcWith([{ turn: hung.client }]), 50)).toBe(0)
    expect(Date.now() - started).toBeLessThan(1000)
    const refused = fakeTurn(async () => Promise.reject(new Error('437')))
    expect(await releaseTurnAllocations(pcWith([{ turn: refused.client }]))).toBe(0)
  })

  it('does nothing for a peer with no TURN client, or nothing to read', async () => {
    expect(await releaseTurnAllocations(pcWith([{ localIp: '127.0.0.1' }]))).toBe(0)
    expect(await releaseTurnAllocations({})).toBe(0)
    expect(await releaseTurnAllocations(null)).toBe(0)
  })
})

const DEAD: RtcTurnServers = { node: 'hkg-1', iceServers: [{ urls: ['turn:127.0.0.1:9?transport=udp'], username: 'u', credential: 'c' }] }

const offer = async (): Promise<{ phone: RTCPeerConnection; sdp: string }> => {
  const phone = new RTCPeerConnection({ iceServers: [], iceAdditionalHostAddresses: ['127.0.0.1'], iceUseIpv6: false })
  phone.createDataChannel('cookrew-probe')
  await phone.setLocalDescription(await phone.createOffer())
  await new Promise((resolve) => setTimeout(resolve, 300))
  return { phone, sdp: phone.localDescription!.sdp }
}

describe('createRtcHost and TURN allocations', () => {
  it('an offer that does not say it is off the LAN asks for no credentials at all', async () => {
    const { phone, sdp } = await offer()
    const turn = vi.fn(async () => DEAD)
    const host = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'm', turn })
    expect(await host.answer(sdp)).toContain('127.0.0.1')
    expect(await host.answer(sdp, { turn: false })).toContain('127.0.0.1')
    expect(turn).not.toHaveBeenCalled()
    host.close()
    await phone.close()
  }, 15000)

  it('holds at most maxTurnPeers TURN answers: past it, the answer is today\'s', async () => {
    const { phone, sdp } = await offer()
    const turn = vi.fn(async () => DEAD)
    const host = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'm', turn, maxTurnPeers: 1, turnGatherMs: 300, release: async () => 0 })
    expect(await host.answer(sdp, { turn: true })).toContain('127.0.0.1')
    expect(await host.answer(sdp, { turn: true })).toContain('127.0.0.1')
    expect(turn).toHaveBeenCalledTimes(1)
    expect(host.open()).toBe(2)
    host.close()
    await phone.close()
  }, 15000)

  it('gives back the allocation of a TURN peer that ends, and of no other', async () => {
    const { phone, sdp } = await offer()
    const release = vi.fn(async () => 1)
    const host = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'm', turn: async () => DEAD, turnGatherMs: 300, release })
    await host.answer(sdp, { turn: true })
    await host.answer(sdp)
    host.close()
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
    await phone.close()
  }, 15000)
})
