import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { dayKey, openLedger, type LedgerOptions } from '../src/ledger'
import { makeLog } from '../src/log'

const AT = Date.UTC(2026, 10, 29, 10, 0)
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setup(overrides: Partial<LedgerOptions> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-ledger-'))
  dirs.push(dir)
  let now = AT
  const lines: string[] = []
  const file = path.join(dir, 'state', 'ledger.json')
  const options: LedgerOptions = {
    file,
    userCap: 1_000,
    globalCap: 2_500,
    utcOffsetHours: 8,
    resetHour: 0,
    now: () => now,
    log: makeLog((line) => lines.push(line)),
    ...overrides
  }
  return { file, dir, options, open: () => openLedger(options), tick: (ms: number) => void (now += ms), lines }
}

describe('the daily ledger', () => {
  it('names the day by the upstream’s reset clock (UTC+8)', () => {
    expect(dayKey(Date.UTC(2026, 10, 29, 15, 59), 8, 0)).toBe('2026-11-29')
    expect(dayKey(Date.UTC(2026, 10, 29, 16, 0), 8, 0)).toBe('2026-11-30')
  })

  it('reserves within the user cap and refuses past it, counting what is reserved and settled', () => {
    const { open } = setup()
    const ledger = open()
    const first = ledger.reserve('ada', 600)
    expect(first.ok).toBe(true)
    expect(ledger.reserve('ada', 500)).toEqual({ ok: false, code: 'user_daily_limit' })
    if (first.ok) ledger.settle(first.id, 100)
    expect(ledger.spent('ada')).toBe(100)
    expect(ledger.reserve('ada', 900).ok).toBe(true)
    expect(ledger.spent('ada')).toBe(1_000)
  })

  it('refuses everyone past the global cap', () => {
    const { open } = setup()
    const ledger = open()
    expect(ledger.reserve('ada', 1_000).ok).toBe(true)
    expect(ledger.reserve('bob', 1_000).ok).toBe(true)
    expect(ledger.reserve('cy', 600)).toEqual({ ok: false, code: 'global_daily_limit' })
    expect(ledger.reserve('cy', 500).ok).toBe(true)
    expect(ledger.paused()).toBe(true)
  })

  it('is durable: a 0600 file in a 0700 folder that a restart reads back', () => {
    const { open, file, dir } = setup()
    const ledger = open()
    const held = ledger.reserve('ada', 300)
    if (held.ok) ledger.settle(held.id, 250)
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(statSync(path.join(dir, 'state')).mode & 0o777).toBe(0o700)
    }
    expect(open().spent('ada')).toBe(250)
    expect(JSON.parse(readFileSync(file, 'utf8')).days['2026-11-29'].settled).toEqual({ ada: 250 })
  })

  it('starts a new day at the reset: yesterday’s spend no longer counts', () => {
    const { open, tick } = setup()
    const ledger = open()
    const held = ledger.reserve('ada', 1_000)
    if (held.ok) ledger.settle(held.id, 1_000)
    expect(ledger.reserve('ada', 1).ok).toBe(false)
    tick(6 * 3_600_000)
    expect(ledger.spent('ada')).toBe(0)
    expect(ledger.reserve('ada', 1).ok).toBe(true)
  })

  it('settles a crashed request’s reservation at its full amount once it is 15 minutes old', () => {
    const { open, tick, file } = setup()
    expect(open().reserve('ada', 400).ok).toBe(true)
    tick(5 * 60_000)
    const restarted = open()
    expect(restarted.spent('ada')).toBe(400)
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).days['2026-11-29'].reserved)).toHaveLength(1)
    tick(11 * 60_000)
    restarted.sweep()
    const day = JSON.parse(readFileSync(file, 'utf8')).days['2026-11-29']
    expect(day.settled).toEqual({ ada: 400 })
    expect(day.reserved).toEqual({})
  })

  it('settles them on startup when they are already 15 minutes old', () => {
    const { open, tick, file } = setup()
    expect(open().reserve('ada', 400).ok).toBe(true)
    tick(16 * 60_000)
    open()
    expect(JSON.parse(readFileSync(file, 'utf8')).days['2026-11-29'].settled).toEqual({ ada: 400 })
  })

  it('never sweeps a reservation of a request still running in this process', () => {
    const { open, tick } = setup()
    const ledger = open()
    const held = ledger.reserve('ada', 400)
    tick(30 * 60_000)
    ledger.sweep()
    if (held.ok) ledger.settle(held.id, 10)
    expect(ledger.spent('ada')).toBe(10)
  })

  it('admits nothing when it cannot write, and nothing is counted for the refusal', () => {
    const { open, file } = setup()
    const ledger = open()
    // An existing directory at the destination blocks the atomic rename on any platform.
    mkdirSync(file)
    expect(ledger.reserve('ada', 10)).toEqual({ ok: false, code: 'unwritable' })
    rmdirSync(file)
    expect(ledger.spent('ada')).toBe(0)
    expect(ledger.reserve('ada', 10).ok).toBe(true)
  })

  it('refuses to open a torn file rather than forget the day’s spend', () => {
    const { open, file } = setup()
    open().reserve('ada', 1)
    writeFileSync(file, '{ torn')
    expect(() => open()).toThrow(/ledger/)
  })

  it('is raised, never lowered, by what the upstream reports, with a drift line', () => {
    const { open, lines } = setup()
    const ledger = open()
    const held = ledger.reserve('ada', 300)
    if (held.ok) ledger.settle(held.id, 300)
    ledger.observe(new Map([['ada', 200]]), 200)
    expect(ledger.spent('ada')).toBe(300)
    ledger.observe(new Map([['ada', 700]]), 2_400)
    expect(ledger.spent('ada')).toBe(700)
    expect(ledger.global()).toBe(2_400)
    expect(ledger.reserve('bob', 200)).toEqual({ ok: false, code: 'global_daily_limit' })
    ledger.observe(new Map([['ada', 100]]), 100)
    expect(ledger.spent('ada')).toBe(700)
    expect(lines.some((line) => line.includes('"ev":"ledger_drift"') && line.includes('"user":"ada"'))).toBe(true)
  })
})
