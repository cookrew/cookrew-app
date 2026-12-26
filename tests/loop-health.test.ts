// The main thread reading its own loop (src/main/loop-health.ts).
//
// What is pinned: the windows roll and are bounded, a named loop's ticks are
// summarised over the same horizon, timed() records even when the tick
// throws, and stop() leaves nothing running. The delay numbers themselves
// are the machine's to decide, so they are only checked for shape.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { cpuShare, createLoopHealth, type CpuTime, type LoopHealth } from '../src/main/loop-health'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('loop health', () => {
  const open: LoopHealth[] = []
  afterEach(() => {
    for (const h of open.splice(0)) h.stop()
  })
  const make = (over: Parameters<typeof createLoopHealth>[0] = {}): LoopHealth => {
    const h = createLoopHealth(over)
    open.push(h)
    return h
  }

  it('answers a well-formed snapshot from the first read', () => {
    const h = make({ residency: () => ({ store: 2, registry: 3 }) })
    const s = h.snapshot()
    expect(s.loop.lastMinute).toBeNull()
    expect(s.loop.windows).toEqual([])
    expect(s.loop.current.samples).toBeGreaterThanOrEqual(0)
    for (const k of ['p50', 'p95', 'p98', 'max'] as const) expect(Number.isFinite(s.loop.current[k])).toBe(true)
    expect(s.loop.current.elu).toBeGreaterThanOrEqual(0)
    expect(s.loop.current.elu).toBeLessThanOrEqual(1)
    // CPU time is the machine's to decide too: a share of a core, never under nothing.
    expect(s.loop.current.cpu).toBeGreaterThanOrEqual(0)
    expect(Number.isFinite(s.loop.current.cpu)).toBe(true)
    expect(s.loop.current.thread ?? 0).toBeGreaterThanOrEqual(0)
    expect(s.residency).toEqual({ store: 2, registry: 3 })
    expect(s.loops).toEqual({})
    expect(s.uptimeMs).toBeGreaterThanOrEqual(0)
  })

  it('carries the boot timeline it is given, and none when it is given none', () => {
    const boot = { marks: [{ name: 'modules', atMs: 120 }], firstTurn: { atMs: 900, cpuMs: 700 } }
    expect(make({ boot: () => boot }).snapshot().boot).toEqual(boot)
    expect('boot' in make().snapshot()).toBe(false)
  })

  it('carries the routes it is given, read when the snapshot is taken', () => {
    const routes = { 'net GET /api/workspace': { count: 3, ms: 120, maxMs: 60 } }
    expect(make({ routes: () => routes }).snapshot().routes).toEqual(routes)
    expect('routes' in make().snapshot()).toBe(false)
  })

  it('rolls windows on the interval and keeps at most `keep` of them', async () => {
    const h = make({ windowMs: 15, keep: 3 })
    await sleep(120)
    const s = h.snapshot()
    expect(s.loop.windows.length).toBe(3)
    expect(s.loop.lastMinute).toEqual(s.loop.windows[2])
    // Oldest first, and each window starts where the previous one ended.
    for (let i = 1; i < s.loop.windows.length; i += 1) {
      expect(s.loop.windows[i].at).toBeGreaterThanOrEqual(s.loop.windows[i - 1].at)
    }
    expect(s.loop.current.at).toBeGreaterThanOrEqual(s.loop.windows[2].at)
  })

  it('summarises a named loop over its ticks, newest tick called out', () => {
    let clock = 1_800_000_000_000
    const h = make({ now: () => clock })
    h.observe('sessionDrain', 1)
    clock += 5000
    h.observe('sessionDrain', 3)
    clock += 5000
    h.observe('sessionDrain', 2)
    const { loops } = h.snapshot()
    expect(loops.sessionDrain).toEqual({ count: 3, p50: 2, p95: 2.9, max: 3, lastMs: 2, lastAt: clock })
  })

  it('reads a loop that ticked past what is kept as its newest 4000, at every count on the way', () => {
    // The list is cut back in pieces, not at every tick: a read must not see the piece that is over.
    let clock = 1_800_000_000_000
    const h = make({ now: () => clock })
    for (let i = 1; i <= 9_300; i += 1) {
      h.observe('sessionDrain', i)
      if (i === 4_000 || i === 4_001 || i === 4_499 || i === 4_500 || i === 4_501 || i === 9_300) {
        clock += 2_000 // past the read's own memo
        const ticks = h.snapshot().loops.sessionDrain
        const kept = Math.min(i, 4_000)
        expect(ticks.count, `after ${i}`).toBe(kept)
        expect(ticks.max, `after ${i}`).toBe(i)
        expect(ticks.lastMs, `after ${i}`).toBe(i)
        // The newest `kept` are i-kept+1 … i: their median is the middle of that run.
        expect(ticks.p50, `after ${i}`).toBe(i - (kept - 1) / 2)
      }
    }
  })

  it('forgets ticks older than the kept horizon', () => {
    let clock = 1_800_000_000_000
    const h = make({ now: () => clock, windowMs: 1000, keep: 2 })
    h.observe('boardProbe', 500)
    clock += 5000 // beyond keep × windowMs
    h.observe('boardProbe', 1)
    expect(h.snapshot().loops.boardProbe.count).toBe(1)
    expect(h.snapshot().loops.boardProbe.max).toBe(1)
  })

  it('counts the fleet’s builds under their own name, handed from the daemon to the fleet service', () => {
    const h = make()
    h.observe('fleetBuild', 576) // the cold one, in the loop's first turn
    h.observe('fleetBuild', 3)
    expect(h.snapshot().loops.fleetBuild).toMatchObject({ count: 2, max: 576, lastMs: 3 })
    // Three hands pass it on, and no unit test can make the daemon's main file.
    const source = (file: string): string => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', file), 'utf8')
    expect(source('index.ts')).toContain("fleetBuilt: (ms) => loopHealth.observe('fleetBuild', ms)")
    expect(source('mobile-server.ts')).toContain('observe: (ms) => deps.fleetBuilt?.(ms)')
    expect(source(path.join('fleet', 'mount.ts'))).toContain('observe: options.observe')
  })

  it('timed() records the tick and re-throws what it threw', () => {
    const h = make()
    expect(() =>
      h.timed('boardProbe', () => {
        throw new Error('tmux exploded')
      })
    ).toThrow('tmux exploded')
    expect(h.timed('boardProbe', () => 42)).toBe(42)
    expect(h.snapshot().loops.boardProbe.count).toBe(2)
  })

  it('sees a stall it was awake for', async () => {
    const h = make()
    await sleep(60) // let the sampler take its first timer before the stall
    const until = performance.now() + 80
    while (performance.now() < until) {
      // hold the loop
    }
    await sleep(60)
    const s = h.snapshot()
    expect(s.loop.current.max, JSON.stringify(s.loop.current)).toBeGreaterThanOrEqual(30)
    expect(s.loop.current.elu).toBeGreaterThan(0)
  })

  // WHY CPU TIME IS READ AT ALL (2026-12-25): the loop's utilisation of an idle process read
  // 0.97 while the CPU profiler sampled it, and rises with the wait for a core on a loaded
  // machine. CPU time does neither, so a window says both.
  it('says how much CPU time the process and the loop\'s thread spent in the window', () => {
    let clock = 1_800_000_000_000
    let spent: CpuTime = { user: 5_000_000, system: 1_000_000 }
    let own: CpuTime = { user: 2_000_000, system: 500_000 }
    const h = make({ now: () => clock, cpuTime: () => spent, threadCpuTime: () => own })
    // Ten seconds on: 1.5 s of CPU by all threads (1.2 s user, 0.3 s system), 0.4 s of it by this one.
    clock += 10_000
    spent = { user: 6_200_000, system: 1_300_000 }
    own = { user: 2_350_000, system: 550_000 }
    const { current } = h.snapshot().loop
    expect(current.elapsedMs).toBe(10_000)
    expect(current.cpu).toBe(0.15)
    expect(current.thread).toBe(0.04)
  })

  it('counts every thread of the process, so a window can pass one core', () => {
    let clock = 1_800_000_000_000
    let spent: CpuTime = { user: 0, system: 0 }
    const h = make({ now: () => clock, cpuTime: () => spent, threadCpuTime: null })
    clock += 2000
    spent = { user: 4_000_000, system: 1_000_000 }
    const { current } = h.snapshot().loop
    expect(current.cpu).toBe(2.5)
    // A runtime with no clock for one thread says nothing of it, not a zero.
    expect('thread' in current).toBe(false)
  })

  it('starts each window from the CPU time at the roll before it, not from the start', async () => {
    // Each reading is 3 ms of CPU past the last (1 ms for the thread): a window reads once at
    // its end and once more for the base of the next, so every window spent exactly one step.
    let readings = 0
    let ownReadings = 0
    const h = make({
      windowMs: 15,
      keep: 4,
      cpuTime: () => ({ user: (readings += 1) * 3000, system: 0 }),
      threadCpuTime: () => ({ user: (ownReadings += 1) * 1000, system: 0 })
    })
    await sleep(130)
    const { windows } = h.snapshot().loop
    expect(windows.length).toBe(4)
    for (const window of windows) {
      expect(window.cpu).toBe(cpuShare({ user: 0, system: 0 }, { user: 3000, system: 0 }, window.elapsedMs))
      expect(window.thread).toBe(cpuShare({ user: 0, system: 0 }, { user: 1000, system: 0 }, window.elapsedMs))
    }
  })
})

describe('cpuShare', () => {
  it('is the CPU time between two readings over the time that passed, to three places', () => {
    expect(cpuShare({ user: 1_000_000, system: 0 }, { user: 1_250_000, system: 83_000 }, 1000)).toBe(0.333)
    expect(cpuShare({ user: 0, system: 0 }, { user: 60_000_000, system: 0 }, 60_000)).toBe(1)
    expect(cpuShare({ user: 7, system: 9 }, { user: 7, system: 9 }, 60_000)).toBe(0)
  })

  it('is nothing over no time, and never under nothing', () => {
    expect(cpuShare({ user: 0, system: 0 }, { user: 5000, system: 0 }, 0)).toBe(0)
    expect(cpuShare({ user: 0, system: 0 }, { user: 5000, system: 0 }, -3)).toBe(0)
    expect(cpuShare({ user: 9000, system: 0 }, { user: 5000, system: 0 }, 100)).toBe(0)
  })
})
