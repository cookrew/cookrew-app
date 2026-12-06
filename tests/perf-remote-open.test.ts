import { describe, expect, it } from 'vitest'
import { FIRST_CARD_SELECTOR, beaconClockPeriods, bootBudget, bootCharged, isShippedSerif, requestKind, summarise, type RecordedRequest } from '../scripts/perf-remote-open.mjs'

/**
 * The remote-open recorder (scripts/perf-remote-open.mjs) feeds the nightly
 * perf eval, and its request rule feeds the CI gate (tests/perf/
 * remote-open.perf.ts). Plain JS, so these pin what a typo would break
 * quietly: what counts as a boot request, and that a boot with no first card
 * is reported as unmeasured rather than as everything the settle saw.
 */

describe('what a boot request is', () => {
  it('streams are the held-open EventSources, by path, on the LAN and through the relay', () => {
    expect(requestKind('/api/events?boot=abc&token=t')).toBe('stream')
    expect(requestKind('/api/fleet/stream?token=t')).toBe('stream')
    expect(requestKind('/api/terminal/t1/stream')).toBe('stream')
    expect(requestKind('https://cookrew.dev/relay/@me/desktop/d1/api/fleet/stream')).toBe('stream')
    // Reads that share a prefix with a stream are requests, not streams.
    expect(requestKind('/api/events/query?type=note.created')).toBe('request')
    expect(requestKind('/api/terminal/t1/stream/open')).toBe('request')
  })

  it('thumbnails and the beacon are told apart from the requests the boot is charged with', () => {
    expect(requestKind('/api/browser/thumbs?ids=a,b')).toBe('thumb')
    expect(requestKind('/api/browser/b1/thumb')).toBe('thumb')
    expect(requestKind('/api/beacon')).toBe('beacon')
    expect(requestKind('/api/workspace')).toBe('request')
    expect(requestKind('/assets/App-x.js')).toBe('request')
  })

  it('charges the first beacon and none after it, and no stream or thumb', () => {
    const rows = ['/api/beacon', '/api/workspace', '/api/events?boot=x', '/api/beacon', '/api/browser/thumbs', '/api/beacon']
    expect(bootCharged(rows, (p) => p)).toEqual(['/api/beacon', '/api/workspace'])
  })

  it('looks for the zoom view’s agent, not the retired canvas card', () => {
    expect(FIRST_CARD_SELECTOR).toBe('.zv-card')
  })
})

// The two boots CI recorded on 2026-12-06 (PR #144, gates): Linux fetched the
// shipped serif and was charged 30; the Mac found Iowan and was charged 29.
const BOOT_API = [
  '/api/account', '/api/activity', '/api/agents', '/api/auth/status', '/api/beacon', '/api/browser/capabilities',
  '/api/events/query?limitPerType=200&types=note.created', '/api/events/query?since=1&types=note.deleted',
  '/api/listen', '/api/presets', '/api/roles', '/api/route?route=2', '/api/skin', '/api/teams',
  '/api/terminal-session', '/api/tuning', '/api/workspace', '/api/workspaces'
]
const BOOT_STATIC = [
  '/?token=fixture-token', '/assets/index-DiAHL7zt.css', '/assets/App-HMSvCE-d.js', '/assets/WorkspaceTileShot-DszYym-k.js',
  '/assets/index-GMUw-NlH.js', '/assets/vendor-a.js', '/assets/vendor-b.js', '/assets/zoom-c.js', '/assets/chunk-d.js',
  '/assets/inter-8kRkwJBP.woff2', '/assets/jetbrains-mono-Db4Uuiha.woff2'
]
const LINUX_BOOT = [...BOOT_STATIC, ...BOOT_API, '/assets/literata-COBq-Zn3.woff2']
const MAC_BOOT = [...BOOT_STATIC, ...BOOT_API]

describe('the shipped serif (styles.css · Literata)', () => {
  it('is the Literata file by name, on the LAN and through the relay, and nothing else', () => {
    expect(isShippedSerif('/assets/literata-COBq-Zn3.woff2')).toBe(true)
    expect(isShippedSerif('https://cookrew.dev/relay/@me/desktop/mac-1/assets/literata-X1.woff2')).toBe(true)
    expect(isShippedSerif('/assets/inter-8kRkwJBP.woff2')).toBe(false)
    expect(isShippedSerif('/assets/literata-COBq-Zn3.woff2.map')).toBe(false)
    expect(isShippedSerif('/api/literata')).toBe(false)
  })

  it('is budgeted apart: the Linux boot CI recorded is within budget, the same boot on a Mac is not', () => {
    expect(LINUX_BOOT).toHaveLength(30)
    const linux = bootBudget(LINUX_BOOT, 'linux')
    expect(linux).toEqual({ serif: 1, serifAllowed: 1, charged: 29, api: 18, static: 11 })
    // A Mac has Iowan: a Mac boot that fetches the file is the regression styles.css's unicode-range guards.
    expect(bootBudget(LINUX_BOOT, 'darwin').serifAllowed).toBe(0)
    expect(bootBudget(MAC_BOOT, 'darwin')).toEqual({ serif: 0, serifAllowed: 0, charged: 29, api: 18, static: 11 })
  })

  it('never hides a real extra request behind the allowance', () => {
    const plusOne = bootBudget([...LINUX_BOOT, '/assets/late-chunk.js'], 'linux')
    expect(plusOne.charged).toBe(30)
    expect(plusOne.static).toBe(12)
    expect(bootBudget([...LINUX_BOOT, '/assets/literata-again.woff2'], 'linux').serif).toBe(2)
  })
})

// The beacon clock as the page's sends were seen on CI (2026-12-07, debug
// traces): the boot beacon at 0, then the 3 s clock.
describe('the beacon clock, judged by period', () => {
  const P = 3000
  it('a tick that ran late and the on-time tick after it are two periods, not an off-clock beacon', () => {
    // macos-latest: the first tick waited 1.5 s on a booting page, the next kept the clock (gap 1474 ms).
    expect(beaconClockPeriods([0, 4544, 6018, 9010, 12036], P)).toEqual({ periods: [1, 2, 3, 4], repeated: [], early: [] })
    // ubuntu-latest: on time.
    expect(beaconClockPeriods([0, 3002, 6002, 9002], P)).toEqual({ periods: [1, 2, 3], repeated: [], early: [] })
  })

  it('a second clock or an off-clock beacon puts two sends in one period', () => {
    expect(beaconClockPeriods([0, 1500, 3000, 4500, 6000], P).repeated.length).toBeGreaterThan(0)
    expect(beaconClockPeriods([0, 3000, 3900, 6000], P).repeated).toEqual([1])
  })

  it('a send before the clock could have ticked is early', () => {
    expect(beaconClockPeriods([0, 1200, 3000], P).early).toEqual([1200])
  })

  it('a boot send that left a little after the clock started still sees the first tick in period 1', () => {
    expect(beaconClockPeriods([0, 2700, 5700, 8700], P)).toEqual({ periods: [1, 2, 3], repeated: [], early: [] })
  })
})

describe('the summary', () => {
  const at = (url: string, start: number): RecordedRequest => ({ url: `http://c.local${url}`, type: 'Fetch', start, end: start + 0.01, bytes: 100, status: 200 })
  const requests = [at('/', 0), at('/api/workspace', 0.1), at('/api/beacon', 0.1), at('/api/events?boot=x', 0.1), at('/api/beacon', 3.1), at('/api/late', 9)]

  it('counts the window from first card to two seconds after it', () => {
    const s = summarise({ requests, navStart: 0, marks: { firstCard: 500 }, settleS: 12 })
    expect(s.boot.measured).toBe(true)
    // The document, the workspace, the first beacon: not the stream, the second beacon or the late read.
    expect(s.boot.requests).toBe(3)
    expect(s.firstCardMs).toBe(500)
  })

  it('a boot that drew no card is NOT MEASURED, never charged with the whole settle', () => {
    const s = summarise({ requests, navStart: 0, marks: { firstCard: null }, settleS: 12 })
    expect(s.boot.measured).toBe(false)
    expect(s.boot.requests).toBeNull()
    expect(s.interactiveMs).toBeNull()
  })
})
