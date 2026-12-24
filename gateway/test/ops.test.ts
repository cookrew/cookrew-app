import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openLedger } from '../src/ledger'
import { openLedgerHistory } from '../src/ledger-history'
import { OPS_HISTORY_KEY_FILE, openHistoryKey } from '../src/ops-history-key'
import { opsUsage } from '../src/ops'
import { silentLog, type LogFields } from '../src/log'
import { NOW, signClaims } from './support/pass-kit'
import { ask, chat, makeWorld, PRICE, type World } from './support/world'

/**
 * THE OPERATOR'S READ: the named users' credits today and for 30 days, behind
 * an ops pass naming the gateway's own operator, asked by POST with the names.
 * Anyone else is answered as at a path that does not exist; each answered read
 * is one audit line. Past days are filed under an HMAC with the gateway's own
 * key, never under a name.
 */

let world: World | null = null
afterEach(async () => {
  await world?.close()
  world = null
})

const bearer = (pass: string) => ({ authorization: `Bearer ${pass}` })
const opsPass = (w: World, overrides: Record<string, unknown> = {}): string =>
  signClaims(
    {
      scope: 'ops',
      aud: 'cookrew-models-ops',
      sub: 'drej',
      jti: `ops-${Math.random().toString(36).slice(2)}`,
      iat: Math.floor(NOW / 1000) - 10,
      exp: Math.floor(NOW / 1000) + 100,
      kid: w.signer.kid,
      ...overrides
    },
    w.signer.privateKey
  )
const named = (users: unknown) => ({ users })

describe('POST /cookrew/ops/usage', () => {
  it('answers the operator the named users’ day only, and writes one audit line with no names or figures', async () => {
    world = await makeWorld({ opsOwner: 'drej' })
    const w = world
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })).status).toBe(200)
    const answer = await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(w)), body: named(['ada', 'bob']) })
    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('private, no-store')
    expect(answer.json()).toMatchObject({ today: { users: { ada: 10 * PRICE.input + 3 * PRICE.output } }, userDailyCredit: 14_000_000, globalDailyCredit: 100_000_000, creditsPerCny: 1_000_000 })
    // A user not asked for is not in the answer.
    const other = await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(w)), body: named(['bob']) })
    expect((other.json().today as { users: Record<string, number> }).users).toEqual({})
    const audit = readFileSync(path.join(w.stateDir, 'ops-audit.log'), 'utf8').trim().split('\n')
    expect(audit).toHaveLength(2)
    expect(JSON.parse(audit[0])).toEqual({ at: NOW, by: 'drej', route: '/cookrew/ops/usage' })
    // The names were in memory only: not in the audit or the request log.
    expect(w.lines.filter((line) => line.includes('"bob"') || line.includes('bob'))).toEqual([])
  })

  it('refuses the operator a list too long, a bad name, other fields, a non-list and a GET', async () => {
    world = await makeWorld({ opsOwner: 'drej' })
    const w = world
    const tooMany = Array.from({ length: 5_001 }, (_, i) => `u${i}`)
    for (const body of [named(tooMany), named(['Ada']), named(['a'.repeat(33)]), named(['ok', 7]), { users: ['ada'], extra: 1 }, named('ada'), [], 'not json']) {
      expect((await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(w)), body })).status).toBe(400)
    }
    const huge = JSON.stringify(named(['x'.repeat(300_000)]))
    expect((await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(w)), body: huge })).status).toBe(413)
    expect((await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(w)) })).status).toBe(405)
  })

  it('is not there for anyone but the operator: each caller is answered as at a path that does not exist (review L1)', async () => {
    world = await makeWorld({ opsOwner: 'drej' })
    const w = world
    const same = async (headers: Record<string, string>, body?: unknown): Promise<void> => {
      const ops = await ask(w.origin, '/cookrew/ops/usage', { headers, body })
      const none = await ask(w.origin, '/cookrew/nothing-here', { headers, body })
      expect([ops.status, ops.text]).toEqual([none.status, none.text])
    }
    for (const body of [undefined, named(['ada']), named(Array.from({ length: 6_000 }, () => 'x'))]) {
      await same({}, body)
      for (const pass of [
        w.signer.mint({ sub: 'drej' }),
        opsPass(w, { sub: 'mallory' }),
        opsPass(w, { exp: Math.floor(NOW / 1000) + 600 }),
        opsPass(w, { iat: Math.floor(NOW / 1000) - 200, exp: Math.floor(NOW / 1000) - 1 }),
        opsPass(w, { scope: 'models' }),
        opsPass(w, { dev: 'x' })
      ]) {
        await same(bearer(pass), body)
      }
    }
    // A model pass reaches the ordinary door: the route reads as unknown (404), not as a refusal of its own.
    expect((await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(w.signer.mint()), body: named(['ada']) })).status).toBe(404)
    // An ops pass opens no model call.
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(opsPass(w)), body: chat() })).status).toBe(401)
    await w.close()
    world = await makeWorld({ opsOwner: '' })
    const nobody = world
    const ops = await ask(nobody.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(nobody)), body: named(['ada']) })
    const none = await ask(nobody.origin, '/cookrew/nothing-here', { headers: bearer(opsPass(nobody)), body: named(['ada']) })
    expect([ops.status, ops.text]).toEqual([none.status, none.text])
  })
})

describe('ledger history (review L3)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000
  const withDir = (run: (dir: string) => void): void => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gw-history-'))
    try {
      mkdirSync(path.join(dir, 'state'), { mode: 0o700 })
      run(path.join(dir, 'state'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  /** Four days of ada (100..103), then today bob 5. */
  const fourDays = (state: string) => {
    let at = Date.UTC(2026, 11, 1, 4)
    const keyer = openHistoryKey(path.join(state, OPS_HISTORY_KEY_FILE), silentLog)
    const history = openLedgerHistory(path.join(state, 'ledger-history.json'), keyer, silentLog)
    const ledger = openLedger({ file: path.join(state, 'ledger.json'), userCap: 1e9, globalCap: 1e10, utcOffsetHours: 8, resetHour: 0, now: () => at, history })
    for (let day = 0; day < 4; day += 1) {
      const held = ledger.reserve('ada', 100)
      if (held.ok) ledger.settle(held.id, 100 + day)
      at += DAY_MS
    }
    const ask = ledger.reserve('bob', 5)
    if (ask.ok) ledger.settle(ask.id, 5)
    return { ledger, history }
  }

  it('files dropped days under the gateway’s own key: no name and no plain digest on disk; read back by name', () => {
    withDir((state) => {
      const { ledger, history } = fourDays(state)
      const usage = opsUsage({ ledger, history, userDailyCredit: 1e9, globalDailyCredit: 1e10 }, ['ada', 'bob'])
      expect(usage.today).toEqual({ day: '2026-12-05', users: { bob: 5 }, global: 5 })
      expect(usage.history.map((d) => [d.day, d.users.ada])).toEqual([
        ['2026-12-04', 103],
        ['2026-12-03', 102],
        ['2026-12-02', 101],
        ['2026-12-01', 100]
      ])
      expect(usage.historySince).toBe('2026-12-01')
      const file = readFileSync(path.join(state, 'ledger-history.json'), 'utf8')
      expect(JSON.parse(file).version).toBe(2)
      expect(file).not.toContain('ada')
      for (const guess of ['ada', 'cookrew-retired:ada', 'user:ada']) expect(file).not.toContain(createHash('sha256').update(guess).digest('hex'))
      expect(JSON.stringify(opsUsage({ ledger, history, userDailyCredit: 1, globalDailyCredit: 1 }, ['bob']).history)).not.toContain('ada')
      // The key: 0600, 32 bytes hex, and never in the history file.
      const key = readFileSync(path.join(state, OPS_HISTORY_KEY_FILE), 'utf8').trim()
      expect(key).toMatch(/^[0-9a-f]{64}$/)
      // Windows keeps no mode bits; the gateway runs on Linux.
      if (process.platform !== 'win32') expect(statSync(path.join(state, OPS_HISTORY_KEY_FILE)).mode & 0o777).toBe(0o600)
      expect(file).not.toContain(key)
    })
  })

  it('drops a version-1 file, and history kept under a key that can no longer be read', () => {
    withDir((state) => {
      const file = path.join(state, 'ledger-history.json')
      writeFileSync(file, JSON.stringify({ version: 1, days: { '2026-11-30': { users: { ada: 9 }, global: 9 } } }))
      const lines: string[] = []
      const log = (entry: LogFields): void => void lines.push(JSON.stringify(entry))
      const first = openLedgerHistory(file, openHistoryKey(path.join(state, OPS_HISTORY_KEY_FILE), log), log)
      expect(first.since()).toBeNull()
      first.keep([{ day: '2026-12-01', users: { ada: 4 }, global: 4 }])
      expect(first.before('2026-12-02', ['ada'])).toEqual([{ day: '2026-12-01', users: { ada: 4 }, global: 4 }])
      // The key file is unreadable now: a new key, the old history no longer counts, and nothing stops.
      writeFileSync(path.join(state, OPS_HISTORY_KEY_FILE), 'garbage')
      const again = openLedgerHistory(file, openHistoryKey(path.join(state, OPS_HISTORY_KEY_FILE), log), log)
      expect(again.since()).toBeNull()
      const key = readFileSync(path.join(state, OPS_HISTORY_KEY_FILE), 'utf8').trim()
      expect(key).toMatch(/^[0-9a-f]{64}$/)
      expect(lines.join('\n')).not.toContain(key)
    })
  })
})
