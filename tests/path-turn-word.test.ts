// A TURN-RELAYED LINK IS NAMED AS ONE (shared/path-badge.ts, cast-stats.ts,
// main/path-reports.ts): the badge says TURN, a cast report's line is `turn`,
// and a path report from a phone on TURN is kept, not refused.
import { describe, expect, it } from 'vitest'
import { pathBadgeView, planeWordOf } from '../src/shared/path-badge'
import { sanitizeCastStats } from '../src/shared/cast-stats'
import { dataPlane, setDataPlane, resetDataPlane } from '../src/renderer/src/data-plane'
import { pathWordOf } from '../src/renderer/src/console/machine-paths'
import { readPathReport } from '../src/main/path-reports'

describe('the TURN word', () => {
  it('maps each plane kind to its word, TURN apart from LAN and TAILNET', () => {
    expect(['lan', 'tailnet', 'turn', 'relay'].map(planeWordOf)).toEqual(['LAN', 'TAILNET', 'TURN', 'RELAY'])
    expect(pathWordOf({ origin: '', kind: 'turn', transport: 'rtc' })).toBe('TURN')
  })

  it('badges a relayed page on the TURN plane as TURN, with its own sentence', () => {
    const view = pathBadgeView({ origin: 'https://cookrew.dev', link: 'live', relayed: true, plane: 'TURN' })
    expect(view.word).toBe('TURN')
    expect(view.sentence).toMatch(/relay node/)
  })

  it('keeps the TURN plane on the store as a direct link', () => {
    resetDataPlane()
    setDataPlane({ origin: 'https://ignored', kind: 'turn', transport: 'rtc' })
    expect(dataPlane()).toEqual({ origin: '', kind: 'turn', transport: 'rtc' })
    resetDataPlane()
  })
})

describe('cast stats on a TURN link', () => {
  it('takes `turn` as a line', () => {
    const base = {
      t: 'stats', line: 'turn', codec: 'h264', windowMs: 5000, frames: 10, painted: 10, kbps: 100, frameKB: 10,
      paintP50: 1, paintP95: 2, decodeP50: 1, decodeP95: 2, inputP50: 0, inputP95: 0, inputs: 0, dpr: 2, scale: 1
    }
    expect(sanitizeCastStats(base)?.line).toBe('turn')
  })
})

describe('a path report from a phone on TURN', () => {
  it('is kept, with its plane', () => {
    const body = { at: 1_800_000_000_000, plane: 'TURN', permission: 'unsupported', browser: 'Safari 26', attempts: [], probes: [{ kind: 'rtc', name: 'turn:hkg-1', outcome: 'answered', ms: 900 }] }
    expect(readPathReport(body, 1_800_000_000_000)?.plane).toBe('TURN')
  })
})
