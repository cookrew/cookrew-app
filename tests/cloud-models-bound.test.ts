import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCloudModels, passRenewsAt, RENEW_EVERY_MS } from '../src/main/cloud/models'
import { fileCloudRecord, memoryCloudRecord, type CloudRecordStore, type PassIdentity } from '../src/main/cloud/cloud-record'
import type { CloudProviderEntry, CloudProviderWriter } from '../src/main/cloud/magpie-provider'
import type { RegistryAnswer } from '../src/main/cloud/registry-call'
import { MODELS_WORDS } from '../src/shared/cloud-words'

/**
 * THE PASS BELONGS TO ONE REGISTRY, USERNAME AND DEVICE (security review M4),
 * Turn off says when cookrew.dev could not be told and tells it later (L9),
 * and a 24 h pass is renewed once less than a quarter of its life is left,
 * looked at every hour (registry lane: MODEL_PASS_TTL_MS is 24 h).
 */

const HOUR = 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 29, 12)
const ANN: PassIdentity = { registry: 'https://api.cookrew.dev', username: 'ann', deviceId: 'dev-1' }
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url')
const passFor = (iatMs: number, expMs: number): string => `${b64({ scope: 'models', iat: Math.floor(iatMs / 1000), exp: Math.floor(expMs / 1000) })}.c2ln`
const PASS = passFor(NOW, NOW + 24 * HOUR)

function world(options: { identity?: () => PassIdentity | null; record?: CloudRecordStore; held?: CloudProviderEntry | null; post?: () => RegistryAnswer; del?: () => RegistryAnswer; clock?: { at: number }; onPost?: () => void } = {}) {
  const calls: string[] = []
  const clock = options.clock ?? { at: NOW }
  const record = options.record ?? memoryCloudRecord({ owner: options.held ? { ...ANN, at: 1 } : null, revoke: null })
  let held: CloudProviderEntry | null = options.held ?? null
  const writer: CloudProviderWriter = {
    read: () => (record.read().owner ? held : null),
    write: async (input) => {
      calls.push('write')
      record.write({ ...record.read(), owner: { ...(options.identity?.() ?? ANN), at: clock.at } })
      held = { origin: input.origin, models: input.models, pass: input.pass }
      return { ok: true }
    },
    remove: async () => {
      calls.push('remove')
      held = null
      record.write({ ...record.read(), owner: null })
    }
  }
  const models = createCloudModels({
    registry: async (pathname, init = {}) => {
      calls.push(`${init.method ?? 'GET'} ${pathname}`)
      if (init.method === 'POST') {
        options.onPost?.()
        return options.post?.() ?? { ok: true, status: 201, body: { pass: passFor(clock.at, clock.at + 24 * HOUR), exp: 1, origin: 'https://models.cookrew.dev', providerId: 'cookrew', models: ['m'], dailyCredit: 1 } }
      }
      return options.del?.() ?? { ok: true, status: 204, body: null }
    },
    writer,
    record,
    identity: options.identity ?? (() => ANN),
    catalogChanged: () => void calls.push('catalog'),
    http: async () => new Response(JSON.stringify({ usedCredit: 1, dailyCredit: 2, paused: false })),
    now: () => clock.at
  })
  return { models, calls, record, held: () => held, clock }
}

afterEach(() => vi.restoreAllMocks())

describe('a pass bound to its identity', () => {
  it('another account here: the pass is dropped, its entry removed, and nothing is sent with it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, identity: () => ({ ...ANN, username: 'bob', deviceId: 'dev-2' }) })
    expect(await w.models.usage()).toEqual({ ok: false, why: MODELS_WORDS.off })
    expect(w.calls).toContain('remove')
    expect(w.held()).toBeNull()
    // It could not be revoked from here (bob's session is not ann's device): kept to tell later.
    expect(w.record.read().revoke).toMatchObject({ registry: ANN.registry, deviceId: 'dev-1' })
  })

  it('signed out, or another registry: the same', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const identity of [() => null, () => ({ ...ANN, registry: 'https://other.example' })]) {
      const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, identity })
      expect(w.models.status().on).toBe(false)
      await w.models.renewIfDue()
      expect(w.held()).toBeNull()
    }
  })

  it('the identity changed while the pass was minted: it is not installed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let who: PassIdentity = ANN
    const w = world({ identity: () => who, onPost: () => void (who = { ...ANN, username: 'bob', deviceId: 'dev-2' }) })
    expect(await w.models.enable()).toEqual({ ok: false, why: MODELS_WORDS.switched })
    expect(w.calls).not.toContain('write')
  })
})

describe('Turn off', () => {
  it('says so when cookrew.dev could not be told, and tells it on the next hourly look', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let down = true
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, del: () => (down ? { ok: false, reason: 'offline' } : { ok: true, status: 204, body: null }) })
    expect(await w.models.disable()).toEqual({ ok: false, why: MODELS_WORDS.revokeLater })
    expect(w.models.status().on).toBe(false)
    expect(w.record.read().revoke).not.toBeNull()
    down = false
    w.calls.length = 0
    await w.models.tick()
    expect(w.calls).toEqual(['DELETE /v2/me/official-models'])
    expect(w.record.read().revoke).toBeNull()
  })
})

describe('renewal of a 24 h pass', () => {
  it('waits while more than a quarter of its life is left', async () => {
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, clock: { at: NOW + 17 * HOUR } })
    expect(await w.models.renewIfDue()).toBe('fresh')
  })

  it('renews once less than a quarter is left', async () => {
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, clock: { at: NOW + 18 * HOUR + 60_000 } })
    expect(await w.models.renewIfDue()).toBe('renewed')
  })

  it('is looked at every hour, and its renewal time is three quarters through its life', () => {
    expect(RENEW_EVERY_MS).toBe(HOUR)
    expect(passRenewsAt(PASS)).toBe(NOW + 18 * HOUR)
    expect(passRenewsAt('junk')).toBeNull()
  })
})

describe('fileCloudRecord', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })
  it('keeps the owner and a pending revoke on disk, private, and never a pass', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cloud-record-'))
    const file = path.join(dir, 'cloud-models.json')
    fileCloudRecord(file).write({ owner: { ...ANN, at: 5 }, revoke: { registry: ANN.registry, deviceId: 'dev-0', at: 4 } })
    expect(fileCloudRecord(file).read()).toEqual({ owner: { ...ANN, at: 5 }, revoke: { registry: ANN.registry, deviceId: 'dev-0', at: 4 } })
    // Windows has no POSIX modes: the private-mode claim is POSIX's to keep (0.7.x CI).
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})
