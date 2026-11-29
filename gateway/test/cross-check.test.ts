import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createCrossCheck } from '../src/cross-check'
import { openLedger } from '../src/ledger'
import { makeLog } from '../src/log'
import { makeFakeOpenApi } from './support/fake-openapi'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

describe('the upstream cross-check', () => {
  const setup = (at: number) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gw-cross-'))
    dirs.push(dir)
    let now = at
    const lines: string[] = []
    const log = makeLog((line) => lines.push(line))
    const api = makeFakeOpenApi(() => now)
    const ledger = openLedger({ file: path.join(dir, 'ledger.json'), userCap: 1_000, globalCap: 1_000, utcOffsetHours: 8, resetHour: 0, now: () => now, log })
    const check = createCrossCheck({ api, tag: 'cookrew-cloud', ledger, utcOffsetHours: 8, resetHour: 0, intervalMs: 60_000, now: () => now, log })
    return { api, ledger, check, lines, tick: (ms: number) => void (now += ms) }
  }

  it('raises each user and the total from the tagged sub-keys’ spend, ignoring other tags', async () => {
    const { api, ledger, check } = setup(Date.UTC(2026, 10, 29, 10, 0))
    api.seed({ description: 'cookrew:ada', usedCredit: 300 })
    api.seed({ description: 'cookrew:bob', usedCredit: 800 })
    api.seed({ description: 'probe', tags: ['cookrew-cloud-probe'], usedCredit: 9_999 })
    await check.poll()
    expect(ledger.spent('ada')).toBe(300)
    expect(ledger.global()).toBe(1_100)
    expect(ledger.paused()).toBe(true)
  })

  it('is not believed in the first 15 minutes after the reset, when the upstream may not have reset yet', async () => {
    const { api, ledger, check, tick } = setup(Date.UTC(2026, 10, 29, 16, 5))
    api.seed({ description: 'cookrew:ada', usedCredit: 900 })
    await check.poll()
    expect(ledger.spent('ada')).toBe(0)
    tick(11 * 60_000)
    await check.poll()
    expect(ledger.spent('ada')).toBe(900)
  })

  it('keeps the ledger as it is when a poll fails', async () => {
    const { api, ledger, check, lines } = setup(Date.UTC(2026, 10, 29, 10, 0))
    api.failLists(true)
    await check.poll()
    expect(ledger.global()).toBe(0)
    expect(lines.some((line) => line.includes('cross_check_failed'))).toBe(true)
  })
})
