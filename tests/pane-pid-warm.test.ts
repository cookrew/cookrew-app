// THE PANE PID, ASKED BESIDE THE MAIN THREAD FIRST (claude-session-oracle.ts ·
// PanePidCache.warm): pidOf()'s own lookup is a child process waited for, so a
// caller that can await warms the answer first and pidOf() answers from memory.
import { describe, expect, it } from 'vitest'
import { PANE_PID_MISS_TTL_MS, PanePidCache } from '../src/main/claude-session-oracle'

function cache(soon: (id: string) => Promise<number | null>, alive: (pid: number) => boolean = () => true) {
  let now = 1_000
  const waited: string[] = []
  const pids = new PanePidCache(
    (id) => {
      waited.push(id)
      return 99
    },
    alive,
    () => now,
    PANE_PID_MISS_TTL_MS,
    soon
  )
  return { pids, waited, tick: (ms: number) => (now += ms) }
}

describe('warming a pane pid beside the main thread', () => {
  it('answers pidOf from memory afterwards, with no lookup waited for', async () => {
    const { pids, waited } = cache(async () => 4242)
    expect(pids.isWarm('t1')).toBe(false)
    await pids.warm('t1')
    expect(pids.isWarm('t1')).toBe(true)
    expect(pids.pidOf('t1')).toBe(4242)
    expect(waited).toEqual([])
  })

  it('remembers a pane that has no process as a miss, for as long as a waited-for miss', async () => {
    const { pids, waited, tick } = cache(async () => null)
    await pids.warm('t1')
    expect(pids.isWarm('t1')).toBe(true)
    expect(pids.pidOf('t1')).toBeNull()
    expect(waited).toEqual([])
    tick(PANE_PID_MISS_TTL_MS + 1)
    expect(pids.isWarm('t1')).toBe(false)
  })

  it('takes a lookup that failed, or a pid that is not alive, as a miss', async () => {
    const failed = cache(async () => {
      throw new Error('herdr went away')
    })
    await failed.pids.warm('t1')
    expect(failed.pids.pidOf('t1')).toBeNull()
    expect(failed.waited).toEqual([])

    const dead = cache(async () => 4242, () => false)
    await dead.pids.warm('t1')
    expect(dead.pids.pidOf('t1')).toBeNull()
    expect(dead.waited).toEqual([])
  })

  it('asks once for a terminal, however many callers wait', async () => {
    let asked = 0
    let answer: (pid: number) => void = () => undefined
    const { pids } = cache(
      () =>
        new Promise<number>((resolve) => {
          asked += 1
          answer = resolve
        })
    )
    const all = Promise.all([pids.warm('t1'), pids.warm('t1'), pids.warm('t1')])
    answer(7)
    await all
    expect(asked).toBe(1)
    expect(pids.pidOf('t1')).toBe(7)
  })

  it('asks nothing for a terminal already in memory', async () => {
    let asked = 0
    const { pids } = cache(async () => {
      asked += 1
      return 7
    })
    await pids.warm('t1')
    await pids.warm('t1')
    expect(asked).toBe(1)
  })

  it('keeps an answer that came by the waited-for road meanwhile', async () => {
    let answer: (pid: number | null) => void = () => undefined
    const { pids, waited } = cache(() => new Promise<number | null>((resolve) => (answer = resolve)))
    const warming = pids.warm('t1')
    expect(pids.pidOf('t1')).toBe(99)
    answer(7)
    await warming
    expect(pids.pidOf('t1')).toBe(99)
    expect(waited).toEqual(['t1'])
  })

  it('is nothing at all on a backend with no lookup beside the main thread', async () => {
    const waited: string[] = []
    const pids = new PanePidCache((id) => {
      waited.push(id)
      return 5
    }, () => true)
    await pids.warm('t1')
    expect(pids.isWarm('t1')).toBe(false)
    expect(pids.pidOf('t1')).toBe(5)
    expect(waited).toEqual(['t1'])
  })
})
