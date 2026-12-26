// The boot's own account of where it went (src/main/boot-timeline.ts): one synchronous stretch
// from the first line to the loop's first turn, which no reading of the loop could see.
import { describe, expect, it } from 'vitest'
import { createBootTimeline } from '../src/main/boot-timeline'

/** A clock and a CPU meter the test moves by hand. */
function meters(): { now: () => number; cpuMs: () => number; pass: (wallMs: number, cpuMs?: number) => void } {
  const at = { wall: 0, cpu: 0 }
  return {
    now: () => at.wall,
    cpuMs: () => at.cpu,
    pass: (wallMs, cpuMs = wallMs) => {
      at.wall += wallMs
      at.cpu += cpuMs
    }
  }
}

describe('boot timeline', () => {
  it('says when each step ended, in order, since the process started', () => {
    const m = meters()
    const boot = createBootTimeline(m)
    m.pass(118.4)
    boot.mark('modules')
    m.pass(40.3)
    boot.mark('store')
    m.pass(2900)
    boot.mark('browser storage')

    expect(boot.read()).toEqual({
      marks: [
        { name: 'modules', atMs: 118 },
        { name: 'store', atMs: 159 },
        { name: 'browser storage', atMs: 3059 }
      ],
      firstTurn: null
    })
  })

  it('closes the stretch at the loop\'s first turn, with the CPU time used by then', () => {
    const m = meters()
    const boot = createBootTimeline(m)
    m.pass(500, 300)
    boot.mark('ready')
    m.pass(20, 5)
    boot.turned()
    m.pass(1000, 900)
    boot.turned()

    expect(boot.read().firstTurn).toEqual({ atMs: 520, cpuMs: 305 })
  })

  it('takes no mark once the loop has turned: what comes later is not the boot', () => {
    const m = meters()
    const boot = createBootTimeline(m)
    boot.mark('ready')
    boot.turned()
    m.pass(5000)
    boot.mark('a timer an hour later')

    expect(boot.read().marks.map((mark) => mark.name)).toEqual(['ready'])
  })

  it('answers a copy: a reader cannot change what was recorded', () => {
    const boot = createBootTimeline(meters())
    boot.mark('modules')
    boot.turned()
    const first = boot.read()
    first.marks.push({ name: 'made up', atMs: 1 })
    first.marks[0].atMs = 99999
    if (first.firstTurn) first.firstTurn.atMs = 99999

    expect(boot.read()).toEqual({ marks: [{ name: 'modules', atMs: 0 }], firstTurn: { atMs: 0, cpuMs: 0 } })
  })

  it('reads the process\'s own clock and CPU time when given none', () => {
    const boot = createBootTimeline()
    boot.mark('modules')
    boot.turned()
    const { marks, firstTurn } = boot.read()

    expect(marks[0].atMs).toBeGreaterThan(0)
    expect(firstTurn?.atMs).toBeGreaterThanOrEqual(marks[0].atMs)
    expect(firstTurn?.cpuMs).toBeGreaterThan(0)
  })
})
