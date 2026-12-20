import { describe, expect, it } from 'vitest'
import { createMachineCredit, type UsageAnswer } from '../src/main/fleet/machine-credit'

/**
 * A SANDBOX SAYS TODAY'S CREDIT ITSELF (2026-12-20): 96.5% of the day's credit
 * was gone and no surface said so. The sandbox asks the gateway with its own
 * pass; the fleet snapshot carries the answer.
 */
function world(start: { on?: boolean; answers: UsageAnswer[] }) {
  let on = start.on ?? true
  let changes = 0
  let asks = 0
  const reader = createMachineCredit({
    on: () => on,
    usage: async () => {
      asks += 1
      return start.answers[Math.min(asks, start.answers.length) - 1]
    },
    changed: () => void (changes += 1)
  })
  return { reader, turn: (next: boolean) => void (on = next), changes: () => changes, asks: () => asks }
}

const used = (usedCredit: number, paused = false): UsageAnswer => ({ ok: true, value: { usedCredit, dailyCredit: 14_000_000, paused } })

describe('createMachineCredit', () => {
  it('says nothing before the first answer, then what the gateway said', async () => {
    const w = world({ answers: [used(13_514_850)] })
    expect(w.reader.read()).toBeNull()
    await w.reader.refresh()
    expect(w.reader.read()).toEqual({ used: 13_514_850, daily: 14_000_000, paused: false })
    expect(w.changes()).toBe(1)
  })

  it('tells the fleet only when the numbers moved', async () => {
    const w = world({ answers: [used(1), used(1), used(2)] })
    await w.reader.refresh()
    await w.reader.refresh()
    expect(w.changes()).toBe(1)
    await w.reader.refresh()
    expect(w.changes()).toBe(2)
    expect(w.reader.read()?.used).toBe(2)
  })

  it('keeps the last answer when an ask fails', async () => {
    const w = world({ answers: [used(5), { ok: false, why: 'The gateway did not answer.' }] })
    await w.reader.refresh()
    await w.reader.refresh()
    expect(w.reader.read()?.used).toBe(5)
    expect(w.changes()).toBe(1)
  })

  it('asks nothing and says nothing where there is no credit to read', async () => {
    const w = world({ on: false, answers: [used(5)] })
    await w.reader.refresh()
    expect(w.asks()).toBe(0)
    expect(w.reader.read()).toBeNull()
    expect(w.changes()).toBe(0)
  })

  it('goes quiet when Cookrew Cloud models are switched off', async () => {
    const w = world({ answers: [used(5)] })
    await w.reader.refresh()
    w.turn(false)
    expect(w.reader.read()).toBeNull()
    await w.reader.refresh()
    expect(w.changes()).toBe(2)
  })

  it('a usage call that throws is a failed ask, not a crash', async () => {
    const reader = createMachineCredit({ on: () => true, usage: () => Promise.reject(new Error('socket hang up')), changed: () => undefined })
    await expect(reader.refresh()).resolves.toBeUndefined()
    expect(reader.read()).toBeNull()
  })
})
