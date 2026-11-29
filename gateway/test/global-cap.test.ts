import { describe, expect, it } from 'vitest'
import { createGlobalCap } from '../src/global-cap'
import { makeLog } from '../src/log'
import { makeFakeOpenApi } from './support/fake-openapi'

describe('the global daily cap', () => {
  const at = Date.UTC(2026, 10, 29, 10, 0)

  const setup = () => {
    let now = at
    const api = makeFakeOpenApi(() => now)
    const lines: string[] = []
    const cap = createGlobalCap({
      api,
      tag: 'cookrew-cloud',
      cap: 1_000,
      utcOffsetHours: 8,
      resetHour: 0,
      intervalMs: 60_000,
      now: () => now,
      log: makeLog((line) => lines.push(line))
    })
    return { api, cap, lines, tick: (ms: number) => void (now += ms) }
  }

  it('sums what every tagged sub-key used today and pauses at the cap', async () => {
    const { api, cap } = setup()
    const a = api.seed({ description: 'cookrew:ada' })
    api.seed({ description: 'cookrew:bob', usedCredit: 400 })
    api.seed({ description: 'probe', tags: ['cookrew-cloud-probe'], usedCredit: 5_000 })
    await cap.poll()
    expect(cap.paused()).toBe(false)
    api.setUsed(a.id, 600)
    await cap.poll()
    expect(cap.paused()).toBe(true)
    expect(cap.status()).toMatchObject({ usedCredit: 1_000, cap: 1_000, paused: true })
  })

  it('lifts at the upstream’s reset (UTC+8 midnight) even before the next poll', async () => {
    const { api, cap, tick } = setup()
    api.seed({ description: 'cookrew:ada', usedCredit: 2_000 })
    await cap.poll()
    expect(cap.paused()).toBe(true)
    tick(6 * 3_600_000 - 1)
    expect(cap.paused()).toBe(true)
    tick(1)
    expect(cap.paused()).toBe(false)
  })

  it('keeps the last sum when a poll fails', async () => {
    const { api, cap, lines } = setup()
    api.seed({ description: 'cookrew:ada', usedCredit: 2_000 })
    await cap.poll()
    api.failLists(true)
    await cap.poll()
    expect(cap.paused()).toBe(true)
    expect(lines.some((line) => line.includes('global_poll_failed'))).toBe(true)
  })
})
