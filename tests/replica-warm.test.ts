// RRWEB'S CHUNK IS FETCHED WHILE THE CONSOLE IS IDLE (console/replica-warm.ts, QA 2026-12-01: load time).
//
// The first card opened on a phone paid for the replica's code (~525 KB of
// source) before its line even opened. The console now asks for that chunk at
// boot, once the page has painted and is idle, so the first card open finds it
// loaded (rrweb-replayer.ts keeps the one promise). Only with the replica on,
// once, and a failed fetch says nothing: the card asks again when it opens.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WARM_FALLBACK_MS, WARM_IDLE_TIMEOUT_MS, afterFirstPaintIdle, warmReplicaChunk, warmWhenIdle, type IdleWindow } from '../src/renderer/src/console/replica-warm'
import { applyReplicaParam, forgetPageReplicaChoice } from '../src/renderer/src/path/replica-flag'

const ticks = async (): Promise<void> => {
  for (let n = 0; n < 5; n += 1) await Promise.resolve()
}

/** A schedule the test runs by hand. */
function handSchedule(): { schedule: (run: () => void) => void; runs: (() => void)[] } {
  const runs: (() => void)[] = []
  return { schedule: (run) => void runs.push(run), runs }
}

afterEach(() => forgetPageReplicaChoice())

describe('warming the replica chunk', () => {
  it('with the replica off, nothing is scheduled and nothing fetched', () => {
    const hand = handSchedule()
    const prefetch = vi.fn(() => Promise.resolve())
    warmWhenIdle({ enabled: () => false, prefetch, schedule: hand.schedule })
    expect(hand.runs).toHaveLength(0)
    expect(prefetch).not.toHaveBeenCalled()
  })

  it('with it on, the fetch waits for the idle moment, and runs once however often that comes', () => {
    const hand = handSchedule()
    const prefetch = vi.fn(() => Promise.resolve())
    warmWhenIdle({ enabled: () => true, prefetch, schedule: hand.schedule })
    expect(hand.runs).toHaveLength(1)
    expect(prefetch).not.toHaveBeenCalled()
    hand.runs[0]()
    hand.runs[0]()
    expect(prefetch).toHaveBeenCalledTimes(1)
  })

  it('the replica turned off before the idle moment: nothing is fetched', () => {
    const hand = handSchedule()
    let on = true
    const prefetch = vi.fn(() => Promise.resolve())
    warmWhenIdle({ enabled: () => on, prefetch, schedule: hand.schedule })
    on = false
    hand.runs[0]()
    expect(prefetch).not.toHaveBeenCalled()
  })

  it('a fetch that fails is swallowed: no unhandled rejection, nothing thrown', async () => {
    const unhandled: unknown[] = []
    const note = (reason: unknown): void => void unhandled.push(reason)
    process.on('unhandledRejection', note)
    try {
      const hand = handSchedule()
      warmWhenIdle({ enabled: () => true, prefetch: () => Promise.reject(new Error('chunk 404')), schedule: hand.schedule })
      expect(() => hand.runs[0]()).not.toThrow()
      await ticks()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', note)
    }
  })

  it('a fetch that throws as it is asked is swallowed too, and so is a flag that throws', () => {
    const hand = handSchedule()
    warmWhenIdle({
      enabled: () => true,
      prefetch: () => {
        throw new Error('no import()')
      },
      schedule: hand.schedule
    })
    expect(() => hand.runs[0]()).not.toThrow()
    expect(() =>
      warmWhenIdle({
        enabled: () => {
          throw new Error('storage')
        },
        prefetch: () => Promise.resolve(),
        schedule: hand.schedule
      })
    ).not.toThrow()
  })
})

/** A window whose load, frames, idle callbacks and timers run only when the test says. */
function idleWindow(options: { readyState: string; idle: boolean }): IdleWindow & {
  load(): void
  frame(): void
  idleNow(): void
  timers: { run: () => void; ms: number }[]
  idleAsks: { timeout?: number }[]
} {
  let onLoad: (() => void) | null = null
  const frames: (() => void)[] = []
  const idles: (() => void)[] = []
  const timers: { run: () => void; ms: number }[] = []
  const idleAsks: { timeout?: number }[] = []
  const win = {
    document: { readyState: options.readyState },
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'load') onLoad = listener
    },
    requestAnimationFrame: (run: () => void) => {
      frames.push(run)
      return frames.length
    },
    setTimeout: (run: () => void, ms: number) => {
      timers.push({ run, ms })
      return timers.length
    },
    ...(options.idle
      ? {
          requestIdleCallback: (run: () => void, opts?: { timeout?: number }) => {
            idles.push(run)
            idleAsks.push(opts ?? {})
            return idles.length
          }
        }
      : {}),
    load: () => onLoad?.(),
    frame: () => frames.splice(0).forEach((run) => run()),
    idleNow: () => idles.splice(0).forEach((run) => run()),
    timers,
    idleAsks
  }
  return win
}

describe('the idle moment', () => {
  it('never during the first paint: after the page has loaded and a frame has been drawn, when the browser is idle', () => {
    const win = idleWindow({ readyState: 'loading', idle: true })
    const run = vi.fn()
    afterFirstPaintIdle(win)(run)
    win.frame()
    win.idleNow()
    expect(run).not.toHaveBeenCalled()
    win.load()
    win.idleNow()
    expect(run).not.toHaveBeenCalled()
    win.frame()
    expect(run).not.toHaveBeenCalled()
    expect(win.idleAsks).toEqual([{ timeout: WARM_IDLE_TIMEOUT_MS }])
    win.idleNow()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a page already loaded starts at the next frame', () => {
    const win = idleWindow({ readyState: 'complete', idle: true })
    const run = vi.fn()
    afterFirstPaintIdle(win)(run)
    win.frame()
    win.idleNow()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a browser without requestIdleCallback (Safari) waits a while after that frame instead', () => {
    const win = idleWindow({ readyState: 'complete', idle: false })
    const run = vi.fn()
    afterFirstPaintIdle(win)(run)
    expect(win.timers).toEqual([])
    win.frame()
    expect(win.timers.map((timer) => timer.ms)).toEqual([WARM_FALLBACK_MS])
    expect(run).not.toHaveBeenCalled()
    win.timers[0].run()
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe("the console's boot", () => {
  it('warmReplicaChunk fetches once the page is idle, with the replica on', async () => {
    // On explicitly: the flag is off by default pending the security audit (path/replica-flag.ts).
    applyReplicaParam('?replica=1', null)
    const win = idleWindow({ readyState: 'complete', idle: true })
    const prefetch = vi.fn(() => Promise.resolve())
    warmReplicaChunk(win, prefetch)
    win.frame()
    win.idleNow()
    expect(prefetch).toHaveBeenCalledTimes(1)
  })

  it('warmReplicaChunk does nothing with the replica off (?replica=0)', () => {
    applyReplicaParam('?replica=0', null)
    const win = idleWindow({ readyState: 'complete', idle: true })
    const prefetch = vi.fn(() => Promise.resolve())
    warmReplicaChunk(win, prefetch)
    win.frame()
    win.idleNow()
    expect(prefetch).not.toHaveBeenCalled()
  })

  it('is asked for by the console wiring, after the ?replica= flag is read from the address', () => {
    const wiring = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'console', 'console-wiring.ts'), 'utf8')
    const flag = wiring.indexOf('applyReplicaParam(turnSearch')
    const warm = wiring.indexOf('warmReplicaChunk(win)')
    expect(flag).toBeGreaterThan(0)
    expect(warm).toBeGreaterThan(flag)
  })

  it('reaches rrweb only through a dynamic import: the replica stays off the first load', () => {
    const warm = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'console', 'replica-warm.ts'), 'utf8')
    expect(warm).not.toMatch(/from '[^']*replica\//)
    expect(warm).toContain("import('../replica/rrweb-replayer')")
  })
})
