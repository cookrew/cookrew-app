// A TURN LINK IS TAKEN ONLY WHEN IT IS FASTER THAN THE RELAY (path/turn-gate.ts):
// measured on the UDP of the owner's Mac (2026-11-29) the HK node's TURN was
// ~3x slower than the warm HTTPS relay (489 vs 162 ms p50). So a TURN link is
// adopted only when its own ping p50 is at least 20% under the relay's
// latency for the same machine, is checked again while it carries the plane,
// and is let go when it is no longer. LAN and tailnet links are as before.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectRtcLink, type RtcLink } from '../src/renderer/src/path/rtc-link'
import { adoptRtcLink } from '../src/renderer/src/path/rtc-adopt'
import { checkTurnLink, turnFaster, watchTurnLink, TURN_GAIN } from '../src/renderer/src/path/turn-gate'
import { RELAY_PLANE, type DataPlane } from '../src/renderer/src/data-plane'
import { decodeFrame, encodeFrame, type RelayFrame } from '../src/shared/relay-frame'

describe('turnFaster', () => {
  it('needs the link at least 20% under the relay, and both measured', () => {
    expect(TURN_GAIN).toBe(0.8)
    expect(turnFaster(100, 162)).toBe(true)
    expect(turnFaster(129, 162)).toBe(true)
    expect(turnFaster(140, 162)).toBe(false)
    expect(turnFaster(489, 162)).toBe(false)
    expect(turnFaster(null, 162)).toBe(false)
    expect(turnFaster(100, null)).toBe(false)
  })
})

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

describe('checkTurnLink', () => {
  it('passes a link 20% under the relay, and says why it refuses one that is not', async () => {
    const fast = { sampleRtt: async () => 100 }
    expect(await checkTurnLink(fast, () => 162)).toEqual({ ok: true, p50: 100, relayMs: 162 })
    const slow = { sampleRtt: async () => 489 }
    expect(await checkTurnLink(slow, () => 162)).toEqual({ ok: false, why: 'slower than the relay (489 vs 162 ms)' })
    expect(await checkTurnLink(fast, () => null)).toEqual({ ok: false, why: 'no relay measure yet' })
    expect(await checkTurnLink({ sampleRtt: async () => null }, () => 162)).toEqual({ ok: false, why: 'no pong' })
  })
})

const adoptWith = async (via: string, p50: number | null, relayMs: number | null) => {
  const adopted: DataPlane[] = []
  const closed: string[] = []
  const gate = vi.fn(async (link: Pick<RtcLink, 'sampleRtt'>) => checkTurnLink(link, () => relayMs))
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
    classify: (name) => (name.startsWith('turn:') ? 'turn' : 'lan'),
    turnGate: gate
  })
  return { row, adopted, closed, gate }
}

describe('adoptRtcLink and the gate', () => {
  it('does not adopt a TURN link slower than the relay: closed, and the row says why', async () => {
    const { row, adopted, closed } = await adoptWith('turn:hkg-1', 489, 162)
    expect(adopted).toEqual([])
    expect(closed).toEqual(['slower than the relay (489 vs 162 ms)'])
    expect(row).toMatchObject({ kind: 'rtc', outcome: 'answered', name: 'turn:hkg-1: slower than the relay (489 vs 162 ms)' })
  })

  it('adopts a TURN link at least 20% faster', async () => {
    const { adopted, closed } = await adoptWith('turn:hkg-1', 100, 162)
    expect(adopted).toEqual([{ origin: '', kind: 'turn', transport: 'rtc' }])
    expect(closed).toEqual([])
  })

  it('never asks the gate about a LAN link', async () => {
    const { adopted, gate } = await adoptWith('192.168.2.40', 900, 10)
    expect(gate).not.toHaveBeenCalled()
    expect(adopted).toEqual([{ origin: '', kind: 'lan', transport: 'rtc' }])
  })
})

describe('watchTurnLink', () => {
  it('keeps a link that stays faster, and lets go of one that degrades', async () => {
    vi.useFakeTimers()
    try {
      const samples = [100, 110, 150]
      const slow = vi.fn()
      const stop = watchTurnLink({ link: { sampleRtt: async () => samples.shift() ?? 150 }, baselineMs: 162, everyMs: 1000, onSlow: slow })
      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(slow).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      expect(slow).toHaveBeenCalledWith('slower than the relay (150 vs 162 ms)')
      await vi.advanceTimersByTimeAsync(5000)
      expect(slow).toHaveBeenCalledTimes(1)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops asking once stopped', async () => {
    vi.useFakeTimers()
    try {
      const sample = vi.fn(async () => 100)
      const stop = watchTurnLink({ link: { sampleRtt: sample }, baselineMs: 162, everyMs: 1000, onSlow: () => undefined })
      stop()
      await vi.advanceTimersByTimeAsync(5000)
      expect(sample).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
