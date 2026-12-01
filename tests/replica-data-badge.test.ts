// WHAT THE PHONE SAYS A CARD HAS COST, AND LOW DATA ON ITS LINE.
//
// Owner 2026-12-02: the owner must be able to SEE what a card costs. The phone
// counts the text it receives on the replica socket (snapshots, changes and
// tiles; JSON and base64 are ASCII, so its length is about its bytes) and the
// badge says it: `原生 · 1.2 MB`, plus `· 低流量` when it asked for low data.
// The counter is reported at most every 500 ms, so tiles never re-render the
// badge per message. It starts at zero for each card open (and each redial).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { replicaBadgeText, replicaTrafficText } from '../src/renderer/src/replica/replica-face'
import { canInflate } from '../src/renderer/src/replica/replica-inflate'
import { replicaPath } from '../src/renderer/src/replica/replica-line'
import { createTrafficMeter, REPLICA_TRAFFIC_MS } from '../src/renderer/src/replica/replica-traffic'
import { runRig, ticks } from './support/replica-run-rig'

const native = { kind: 'native', gen: 1, vw: 390, vh: 844, title: 'x' } as const

describe('a byte count as the badge says it', () => {
  it('is B, KB or MB, one decimal past the first thousand, and nothing at all for zero', () => {
    expect(replicaTrafficText(0)).toBeNull()
    expect(replicaTrafficText(Number.NaN)).toBeNull()
    expect(replicaTrafficText(-1)).toBeNull()
    expect(replicaTrafficText(512)).toBe('512 B')
    expect(replicaTrafficText(1024)).toBe('1.0 KB')
    expect(replicaTrafficText(1229)).toBe('1.2 KB')
    expect(replicaTrafficText(1.2 * 1024 * 1024)).toBe('1.2 MB')
    expect(replicaTrafficText(1024 * 1024 + 1024 * 200)).toBe('1.2 MB')
  })
})

describe('the badge text', () => {
  it('says native with what the card has cost', () => {
    expect(replicaBadgeText(native, { bytes: 1.2 * 1024 * 1024, lowData: false })).toBe('原生 · 1.2 MB')
  })

  it('adds 低流量 when this phone asked for the low-data plan', () => {
    expect(replicaBadgeText(native, { bytes: 1.2 * 1024 * 1024, lowData: true })).toBe('原生 · 1.2 MB · 低流量')
    expect(replicaBadgeText(native, { bytes: 0, lowData: true })).toBe('原生 · 低流量')
  })

  it('says the picture and why, then its cost and the low flag', () => {
    expect(replicaBadgeText({ kind: 'picture', reason: 'timeout' }, { bytes: 0, lowData: false })).toBe('画面 · 原生载入超时')
    expect(replicaBadgeText({ kind: 'picture', reason: 'timeout' }, { bytes: 2 * 1024 * 1024, lowData: true })).toBe(
      '画面 · 原生载入超时 · 2.0 MB · 低流量'
    )
  })

  it('is not shown at all with the replica off', () => {
    expect(replicaBadgeText({ kind: 'off' }, { bytes: 5 * 1024 * 1024, lowData: true })).toBeNull()
  })
})

describe('the traffic meter', () => {
  const clock = (start = 1_000) => {
    let now = start
    const timers: { at: number; run: () => void; live: boolean }[] = []
    return {
      now: () => now,
      schedule: (run: () => void, ms: number) => {
        const timer = { at: now + ms, run, live: true }
        timers.push(timer)
        return () => void (timer.live = false)
      },
      advance: (ms: number) => {
        now += ms
        for (const timer of timers.filter((t) => t.live && t.at <= now)) {
          timer.live = false
          timer.run()
        }
      },
      pending: () => timers.filter((t) => t.live).length
    }
  }

  it('reports the running total at most once every 500 ms', () => {
    const time = clock()
    const reported: number[] = []
    const meter = createTrafficMeter({ report: (bytes) => reported.push(bytes), now: time.now, schedule: time.schedule })
    meter.add(100)
    // A first message is shown at once, not 500 ms late.
    expect(reported).toEqual([100])
    meter.add(50)
    meter.add(25)
    time.advance(REPLICA_TRAFFIC_MS - 1)
    expect(reported).toEqual([100])
    time.advance(1)
    expect(reported).toEqual([100, 175])
    // Nothing new: no report of the same total.
    time.advance(REPLICA_TRAFFIC_MS * 2)
    expect(reported).toEqual([100, 175])
    meter.add(1)
    expect(reported).toEqual([100, 175, 176])
    expect(meter.total()).toBe(176)
  })

  it('ignores a count that is not a positive number, and a disposed meter reports nothing more', () => {
    const time = clock()
    const reported: number[] = []
    const meter = createTrafficMeter({
      report: (bytes) => reported.push(bytes),
      now: time.now,
      schedule: time.schedule,
      everyMs: 100
    })
    for (const value of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) meter.add(value)
    expect(reported).toEqual([])
    meter.add(10)
    expect(reported).toEqual([10])
    meter.add(10)
    expect(time.pending()).toBe(1)
    meter.dispose()
    time.advance(1_000)
    expect(reported).toEqual([10])
  })
})

describe('a replica run counts what it receives', () => {
  it('counts every socket message, tiles included, and reports at most twice a second', async () => {
    const r = runRig()
    await ticks()
    const hello = { t: 'rhello', v: 1, gen: 1, title: 'p', vw: 390, vh: 700 }
    const helloBytes = JSON.stringify(hello).length
    r.receive(hello)
    expect(r.bytes).toEqual([helloBytes])
    const tile = { t: 'rtile', gen: 1, id: 5, seq: 1, w: 10, h: 10, data: '/9j/AAAA' }
    const tileBytes = JSON.stringify(tile).length
    // Same instant: held for the 500 ms window.
    r.receive(tile)
    expect(r.bytes).toEqual([helloBytes])
    r.clock.advance(REPLICA_TRAFFIC_MS)
    expect(r.bytes).toEqual([helloBytes, helloBytes + tileBytes])
  })

  it('a phone without the flag opens exactly today’s URL; one with it carries data=low', async () => {
    const plain = runRig()
    await ticks()
    const encoding = canInflate() ? 'gzip' : 'plain'
    expect(plain.paths).toEqual([replicaPath('r1', encoding, true)])

    const low = runRig({ dataLow: true })
    await ticks()
    expect(low.paths).toEqual([replicaPath('r1', encoding, true, true)])
    expect(low.paths[0]).toContain('data=low')
    plain.run.stop()
    low.run.stop()
  })
})

describe('the card wires the count and the flag into the badge', () => {
  const renderer = path.join(__dirname, '..', 'src', 'renderer', 'src', 'replica')
  const read = (file: string): string => readFileSync(path.join(renderer, file), 'utf8')

  it('the hook resets the count per card open and reports it from the run', () => {
    const hook = read('use-replica-stream.ts')
    expect(hook).toMatch(/setBytes\(0\)/)
    expect(hook).toMatch(/onBytes: setBytes/)
    expect(hook).toMatch(/const dataLow = replicaDataLow\(\)/)
    expect(hook).toMatch(/dataLow,/)
  })

  it('the badge uses the low flag and the counted bytes', () => {
    const frame = read('ReplicaFrame.tsx')
    expect(frame).toContain('replicaBadgeText(view, { bytes, lowData })')
    expect(frame).not.toContain('badge.why === null ? badge.text')
  })
})
