import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openKeyStore } from '../src/key-store'
import { createSubKeys, IssuanceLimited, type SubKeysOptions } from '../src/sub-keys'
import { makeLog } from '../src/log'
import { makeFakeOpenApi } from './support/fake-openapi'
import { NOW } from './support/pass-kit'

const DAY = 86_400_000
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function setup(overrides: Partial<SubKeysOptions> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-subkeys-'))
  dirs.push(dir)
  let now = NOW
  const clock = () => now
  const api = makeFakeOpenApi(clock)
  const file = path.join(dir, 'state', 'sub-keys.json')
  const lines: string[] = []
  const make = (more: Partial<SubKeysOptions> = {}) =>
    createSubKeys({
      api,
      store: openKeyStore(file),
      tag: 'cookrew-cloud',
      dailyCredit: 14_000_000,
      expiration: '90d',
      rotateBeforeMs: 7 * DAY,
      issuancePerMinute: 100,
      now: clock,
      log: makeLog((line) => lines.push(line), clock),
      ...overrides,
      ...more
    })
  return { api, make, keys: make(), tick: (ms: number) => void (now += ms), lines }
}

describe('a user’s own upstream sub-key', () => {
  it('is created on first use with the user’s description, the daily credit, 90 days and the tag', async () => {
    const { api, keys } = setup()
    const key = await keys.keyFor('ada')
    expect(api.keys()).toHaveLength(1)
    expect(api.keys()[0]).toMatchObject({ description: 'cookrew:ada', creditLimit: 14_000_000, tags: ['cookrew-cloud'] })
    expect(api.lastCreate()).toMatchObject({ creditResetInterval: 'daily', expiration: '90d' })
    expect(key).toMatchObject({ id: api.keys()[0].id, apiKey: api.keys()[0].apiKey })
  })

  it('is created ONCE when many requests of one user arrive together', async () => {
    const { api, keys } = setup()
    const release = api.hold()
    const asks = Array.from({ length: 20 }, () => keys.keyFor('ada'))
    release()
    const got = await Promise.all(asks)
    expect(api.creates()).toBe(1)
    expect(new Set(got.map((key) => key.id)).size).toBe(1)
    await Promise.all([keys.keyFor('ada'), keys.keyFor('bob'), keys.keyFor('bob')])
    expect(api.creates()).toBe(2)
  })

  it('is kept across a restart: the store remembers it', async () => {
    const { api, keys, make } = setup()
    const first = await keys.keyFor('ada')
    expect(await make().keyFor('ada')).toEqual(first)
    expect(api.creates()).toBe(1)
  })

  it('is rotated before it expires: a new key, the old one deleted, once under concurrency', async () => {
    const { api, keys, tick } = setup()
    const old = await keys.keyFor('ada')
    tick(84 * DAY)
    const rotated = await Promise.all([keys.keyFor('ada'), keys.keyFor('ada'), keys.keyFor('ada')])
    expect(api.creates()).toBe(2)
    expect(new Set(rotated.map((key) => key.id)).size).toBe(1)
    expect(rotated[0].id).not.toBe(old.id)
    expect(api.removed()).toEqual([old.id])
    expect(rotated[0].expiresAt).toBe(NOW + 84 * DAY + 90 * DAY)
  })

  it('keeps the old key while it still works if the rotation fails, and makes a new one once it has expired', async () => {
    const { api, keys, tick } = setup()
    const old = await keys.keyFor('ada')
    tick(84 * DAY)
    api.failCreates(true)
    expect(await keys.keyFor('ada')).toEqual(old)
    tick(7 * DAY)
    await expect(keys.keyFor('ada')).rejects.toThrow()
    api.failCreates(false)
    expect((await keys.keyFor('ada')).id).not.toBe(old.id)
  })

  it('is replaced only when the key API itself shows it gone or expired, never on a refusal alone', async () => {
    const { api, keys, tick } = setup()
    const first = await keys.keyFor('ada')
    expect(await keys.confirmLost('ada', first.id)).toBe(false)
    api.setEnabled(first.id, false)
    expect(await keys.confirmLost('ada', first.id)).toBe(false)
    expect(await keys.keyFor('ada')).toEqual(first)
    await api.remove(first.id)
    expect(await keys.confirmLost('ada', first.id)).toBe(true)
    const second = await keys.keyFor('ada')
    expect(second.id).not.toBe(first.id)
    tick(91 * DAY)
    api.seed({ description: 'x' })
    expect(await keys.confirmLost('ada', second.id)).toBe(true)
    expect(api.creates()).toBe(2)
  })

  it('never expires by default: made with expiration never, and never rotated', async () => {
    const { api, make, tick } = setup()
    const keys = make({ expiration: 'never' })
    const key = await keys.keyFor('ada')
    expect(api.lastCreate()?.expiration).toBe('never')
    expect(key.expiresAt).toBeNull()
    tick(1_000 * DAY)
    expect(await keys.keyFor('ada')).toEqual(key)
    expect(api.creates()).toBe(1)
  })

  it('makes at most so many new keys a minute, across all users', async () => {
    const { make, tick } = setup()
    const keys = make({ issuancePerMinute: 2 })
    await keys.keyFor('ada')
    await keys.keyFor('bob')
    await expect(keys.keyFor('cy')).rejects.toBeInstanceOf(IssuanceLimited)
    tick(61_000)
    expect((await keys.keyFor('cy')).id).toBeTruthy()
  })

  it('logs who and what happened, never a key', async () => {
    const { keys, lines } = setup()
    const key = await keys.keyFor('ada')
    expect(lines.join('\n')).toContain('"user":"ada"')
    expect(lines.join('\n')).not.toContain(key.apiKey)
  })
})

describe('reconcile at start', () => {
  it('drops stored keys the upstream lost, adopts upstream keys the store lost, and deletes duplicates and the expired', async () => {
    const { api, keys, make } = setup()
    const lost = await keys.keyFor('ada')
    await api.remove(lost.id)
    const adopted = api.seed({ description: 'cookrew:bob', createdAt: NOW - 1000 })
    const duplicate = api.seed({ description: 'cookrew:bob', createdAt: NOW - 5000 })
    const expired = api.seed({ description: 'cookrew:cy', expiresAt: NOW - 1 })
    const foreign = api.seed({ description: 'someone else', tags: ['other'] })
    const fresh = make()
    await fresh.reconcile()
    expect(await fresh.keyFor('bob')).toMatchObject({ id: adopted.id, apiKey: adopted.apiKey })
    expect(api.removed()).toEqual(expect.arrayContaining([duplicate.id, expired.id]))
    expect(api.keys().map((key) => key.id)).toContain(foreign.id)
    expect((await fresh.keyFor('ada')).id).not.toBe(lost.id)
  })

  it('never discards a key made while it runs: issuance waits for it', async () => {
    const { api, keys } = setup()
    const release = api.holdLists()
    const reconciling = keys.reconcile()
    const asked = keys.keyFor('ada')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(api.creates()).toBe(0)
    release()
    await reconciling
    const key = await asked
    expect(api.keys().map((one) => one.id)).toContain(key.id)
    expect(await keys.keyFor('ada')).toEqual(key)
    expect(api.removed()).toEqual([])
  })

  it('keeps a stored key the listing missed, when the key API still has it', async () => {
    const { api, keys } = setup()
    const key = await keys.keyFor('ada')
    api.retag(key.id, [])
    await keys.reconcile()
    expect(await keys.keyFor('ada')).toEqual(key)
    expect(api.creates()).toBe(1)
  })

  it('keeps the stored key when the upstream holds it and another for the same user', async () => {
    const { api, keys, make } = setup()
    const mine = await keys.keyFor('ada')
    const stray = api.seed({ description: 'cookrew:ada', createdAt: NOW + 10 })
    await make().reconcile()
    expect(api.removed()).toEqual([stray.id])
    expect(await make().keyFor('ada')).toEqual(mine)
  })
})
