// THE HEALTH GATE OVER A REAL LINK (path/link-health.ts, rtc-link.ts ·
// sampleRtt): a public link (STUN or TURN) is taken when its own ping comes
// back, however slow, and closed when none does. Replaced the 2026-11-29
// latency gate that refused TURN for being slower than HTTPS.
import { afterEach, describe, expect, it } from 'vitest'
import { connectRtcLink, type RtcLink } from '../src/renderer/src/path/rtc-link'
import { adoptRtcLink, classifyLinkVia } from '../src/renderer/src/path/rtc-adopt'
import { LINK_NO_PONG, checkLinkHealth } from '../src/renderer/src/path/link-health'
import { RELAY_PLANE, type DataPlane } from '../src/renderer/src/data-plane'
import { decodeFrame, encodeFrame, type RelayFrame } from '../src/shared/relay-frame'

/** A Mac that pongs after `delayMs`, or never. */
class SlowChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting'
  bufferedAmount = 0
  delayMs: number | null = 0
  send(data: string): void {
    const frame = decodeFrame(data)
    if (frame?.t !== 'ping' || this.delayMs === null) return
    setTimeout(() => this.deliver({ t: 'pong', at: frame.at }), this.delayMs)
  }
  deliver(frame: RelayFrame): void {
    this.dispatchEvent(new MessageEvent('message', { data: encodeFrame(frame) }))
  }
  close(): void {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.dispatchEvent(new Event('close'))
  }
}

const links: RtcLink[] = []
afterEach(() => {
  for (const link of links.splice(0)) link.close()
})

const openLink = async (via: string): Promise<{ link: RtcLink; channel: SlowChannel }> => {
  let channel!: SlowChannel
  const pc = Object.assign(new EventTarget(), {
    iceGatheringState: 'complete',
    connectionState: 'connected',
    localDescription: { sdp: 'v=0' },
    createDataChannel: () => (channel = new SlowChannel()),
    createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
    setLocalDescription: async () => undefined,
    setRemoteDescription: async () => {
      queueMicrotask(() => {
        channel.readyState = 'open'
        channel.dispatchEvent(new Event('open'))
        channel.deliver({ t: 'ready', name: via })
      })
    },
    close: () => channel.close()
  })
  const link = await connectRtcLink({
    offer: async () => 'v=0',
    trust: async () => ({ ok: true, by: 'device' }),
    peer: () => pc as unknown as RTCPeerConnection,
    gatherMs: 5,
    openMs: 50,
    checkMs: 200
  })
  if (!link) throw new Error('no link')
  links.push(link)
  return { link, channel }
}

describe('sampleRtt', () => {
  it('is the median of its own pongs', async () => {
    const { link, channel } = await openLink('turn:hkg-1')
    channel.delayMs = 40
    const p50 = await link.sampleRtt(3, 10)
    expect(p50).toBeGreaterThanOrEqual(35)
    expect(p50).toBeLessThan(400)
  })

  it('is null when no pong comes, and leaves the link open', async () => {
    const { link, channel } = await openLink('turn:hkg-1')
    channel.delayMs = null
    expect(await link.sampleRtt(2, 10)).toBeNull()
    expect(link.isOpen()).toBe(true)
  })
})

describe('the gate over a real link', () => {
  const adopt = async (via: string, delayMs: number | null) => {
    const { link, channel } = await openLink(via)
    channel.delayMs = delayMs
    const adopted: DataPlane[] = []
    const row = await adoptRtcLink({
      connect: async () => link,
      plane: () => RELAY_PLANE,
      adopt: (plane) => void adopted.push(plane),
      fallBack: () => undefined,
      setLink: () => undefined,
      classify: classifyLinkVia,
      healthGate: checkLinkHealth
    })
    return { row, adopted, link }
  }

  it('adopts a slow TURN link that pongs: no latency comparison with HTTPS', async () => {
    const { adopted, link } = await adopt('turn:hkg-1', 60)
    expect(adopted).toEqual([{ origin: '', kind: 'turn', transport: 'rtc' }])
    expect(link.isOpen()).toBe(true)
  })

  it('closes a STUN link that never pongs, and the plane stays on HTTPS', async () => {
    const { row, adopted, link } = await adopt('direct:stun', null)
    expect(adopted).toEqual([])
    expect(link.isOpen()).toBe(false)
    expect(link.ended()?.reason).toBe(LINK_NO_PONG)
    expect(row).toMatchObject({ outcome: 'answered', name: `direct:stun: ${LINK_NO_PONG}` })
  })
})
