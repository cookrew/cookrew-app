import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openLedger } from '../src/ledger'
import { openLedgerHistory } from '../src/ledger-history'
import { opsUsage } from '../src/ops'
import { opsUserKey } from '../../src/shared/ops'
import { silentLog } from '../src/log'
import { NOW, signClaims } from './support/pass-kit'
import { ask, chat, makeWorld, PRICE, type World } from './support/world'

/**
 * THE OPERATOR'S READ: every user's credits today and for 30 days, behind an
 * ops pass naming the gateway's own operator. Anything else is the same 401
 * an unauthenticated model call gets; each answered read is one audit line.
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

describe('GET /cookrew/ops/usage', () => {
  it('answers the operator every user’s day, and writes one audit line with no figures', async () => {
    world = await makeWorld({ opsOwner: 'drej' })
    const w = world
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })).status).toBe(200)
    const answer = await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(w)) })
    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('private, no-store')
    const body = answer.json()
    expect(body).toMatchObject({ today: { users: { ada: 10 * PRICE.input + 3 * PRICE.output } }, userDailyCredit: 14_000_000, globalDailyCredit: 100_000_000, creditsPerCny: 1_000_000 })
    const audit = readFileSync(path.join(w.stateDir, 'ops-audit.log'), 'utf8').trim().split('\n')
    expect(audit).toHaveLength(1)
    expect(JSON.parse(audit[0])).toEqual({ at: NOW, by: 'drej', route: '/cookrew/ops/usage' })
  })

  it('is not there for anyone but the operator: each caller is answered as at a path that does not exist (review L1)', async () => {
    world = await makeWorld({ opsOwner: 'drej' })
    const w = world
    const same = async (headers: Record<string, string>): Promise<void> => {
      const ops = await ask(w.origin, '/cookrew/ops/usage', { headers })
      const none = await ask(w.origin, '/cookrew/nothing-here', { headers })
      expect([ops.status, ops.text]).toEqual([none.status, none.text])
    }
    await same({})
    for (const pass of [
      w.signer.mint({ sub: 'drej' }),
      opsPass(w, { sub: 'mallory' }),
      opsPass(w, { exp: Math.floor(NOW / 1000) + 600 }),
      opsPass(w, { iat: Math.floor(NOW / 1000) - 200, exp: Math.floor(NOW / 1000) - 1 }),
      opsPass(w, { scope: 'models' }),
      opsPass(w, { dev: 'x' })
    ]) {
      await same(bearer(pass))
    }
    // A model pass reaches the ordinary door: the route reads as unknown (404), not as a refusal of its own.
    expect((await ask(w.origin, '/cookrew/ops/usage', { headers: bearer(w.signer.mint()) })).status).toBe(404)
    // An ops pass opens no model call.
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(opsPass(w)), body: chat() })).status).toBe(401)
    await w.close()
    world = await makeWorld({ opsOwner: '' })
    const nobody = world
    const ops = await ask(nobody.origin, '/cookrew/ops/usage', { headers: bearer(opsPass(nobody)) })
    const none = await ask(nobody.origin, '/cookrew/nothing-here', { headers: bearer(opsPass(nobody)) })
    expect([ops.status, ops.text]).toEqual([none.status, none.text])
  })
})

describe('ledger history', () => {
  it('sums each day the books drop, and the answer reads today, yesterday and the kept days', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gw-history-'))
    try {
      let at = Date.UTC(2026, 11, 1, 4)
      const history = openLedgerHistory(path.join(dir, 'state', 'ledger-history.json'), silentLog)
      const ledger = openLedger({ file: path.join(dir, 'state', 'ledger.json'), userCap: 1e9, globalCap: 1e10, utcOffsetHours: 8, resetHour: 0, now: () => at, history })
      for (let day = 0; day < 4; day += 1) {
        const held = ledger.reserve('ada', 100)
        if (held.ok) ledger.settle(held.id, 100 + day)
        at += 24 * 60 * 60 * 1000
      }
      const ask = ledger.reserve('bob', 5)
      if (ask.ok) ledger.settle(ask.id, 5)
      const usage = opsUsage({ ledger, history, userDailyCredit: 1e9, globalDailyCredit: 1e10 })
      expect(usage.today).toEqual({ day: '2026-12-05', users: { bob: 5 }, global: 5 })
      const ada = opsUserKey('ada')
      expect(usage.history.map((d) => [d.day, d.users[ada]])).toEqual([
        ['2026-12-04', 103],
        ['2026-12-03', 102],
        ['2026-12-02', 101],
        ['2026-12-01', 100]
      ])
      expect(usage.historySince).toBe('2026-12-01')
      // Kept by the deleted-name digest, never by name (review L3).
      const file = readFileSync(path.join(dir, 'state', 'ledger-history.json'), 'utf8')
      expect(JSON.parse(file).days['2026-12-01']).toEqual({ users: { [ada]: 100 }, global: 100 })
      expect(file).not.toContain('ada')
      expect(JSON.stringify(usage.history)).not.toContain('"ada"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
