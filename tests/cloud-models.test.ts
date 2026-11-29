import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCloudModels, passRenewsAt, type CloudModelsDeps } from '../src/main/cloud/models'
import { memoryCloudRecord } from '../src/main/cloud/cloud-record'
import type { CloudProviderEntry, CloudProviderWriter } from '../src/main/cloud/magpie-provider'
import type { RegistryAnswer } from '../src/main/cloud/registry-call'
import { MODELS_WORDS } from '../src/shared/cloud-words'

/**
 * OFFICIAL MODELS ON A DEVICE (main/cloud/models.ts): a fake registry, a fake
 * Magpie writer and a fake gateway. The pass reaches the writer and the
 * gateway's Authorization header, and nothing else: no log line, no answer.
 */

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 29)
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
const passFor = (expSeconds: number, jti = 'j1'): string => `${b64({ scope: 'models', aud: 'cookrew-models', sub: 'ann', dev: 'd1', jti, iat: expSeconds - 30 * 24 * 60 * 60, exp: expSeconds })}.c2lnbmF0dXJl`
const ANN = { registry: 'https://api.cookrew.dev', username: 'ann', deviceId: 'd1' }
const PASS = passFor(Math.floor((NOW + 30 * DAY) / 1000))

const answer = (pass = PASS) => ({ pass, exp: Math.floor((NOW + 30 * DAY) / 1000), origin: 'https://models.cookrew.dev', providerId: 'cookrew', models: ['DeepSeek-V4.1-Flash-HS'], dailyCredit: 14_000_000 })

function world(options: { post?: (n: number) => RegistryAnswer; del?: RegistryAnswer; write?: { ok: true } | { ok: false; why: string }; held?: CloudProviderEntry | null; gateway?: (url: string, init: RequestInit) => Response | Promise<Response> } = {}) {
  const calls: string[] = []
  const written: { origin: string; models: readonly string[]; pass: string }[] = []
  let held: CloudProviderEntry | null = options.held ?? null
  let posts = 0
  const record = memoryCloudRecord({ owner: options.held ? { ...ANN, at: 1 } : null, revoke: null })
  const writer: CloudProviderWriter = {
    read: () => held,
    write: async (input) => {
      calls.push('write')
      written.push(input)
      if (options.write && !options.write.ok) return options.write
      held = { origin: input.origin, models: input.models, pass: input.pass }
      record.write({ ...record.read(), owner: { ...ANN, at: NOW } })
      return { ok: true }
    },
    remove: async () => {
      calls.push('remove')
      held = null
    }
  }
  const gatewayCalls: { url: string; auth: string | null }[] = []
  const deps: CloudModelsDeps = {
    registry: async (pathname, init = {}) => {
      calls.push(`${init.method ?? 'GET'} ${pathname}`)
      if (init.method === 'POST') {
        posts += 1
        return options.post ? options.post(posts) : { ok: true, status: 201, body: answer(posts === 1 ? PASS : passFor(Math.floor((NOW + 31 * DAY) / 1000), `j${posts}`)) }
      }
      if (init.method === 'DELETE') return options.del ?? { ok: true, status: 204, body: null }
      return { ok: true, status: 200, body: null }
    },
    writer,
    record,
    identity: () => ANN,
    catalogChanged: () => void calls.push('catalog'),
    http: async (url, init = {}) => {
      gatewayCalls.push({ url: String(url), auth: new Headers(init.headers).get('authorization') })
      return options.gateway ? options.gateway(String(url), init) : new Response(JSON.stringify({ usedCredit: 1_200_000, dailyCredit: 14_000_000, paused: false }), { status: 200 })
    },
    now: () => NOW
  }
  return { models: createCloudModels(deps), calls, written, gatewayCalls, held: () => held }
}

const errors: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  errors.length = 0
})
const watchErrors = (): void => {
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args.map(String).join(' ')))
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void errors.push(args.map(String).join(' ')))
}

describe('enable', () => {
  it('mints a pass, gives it to Magpie as the Cookrew Cloud provider, and refreshes the catalog', async () => {
    const w = world()
    const done = await w.models.enable()
    expect(done).toEqual({ ok: true, value: { on: true, models: ['DeepSeek-V4.1-Flash-HS'], renewsAt: passRenewsAt(PASS) } })
    expect(w.calls).toEqual(['POST /v2/me/official-models', 'write', 'catalog'])
    expect(w.written).toEqual([{ origin: 'https://models.cookrew.dev', models: ['DeepSeek-V4.1-Flash-HS'], pass: PASS }])
    expect(JSON.stringify(done)).not.toContain(PASS)
  })

  it('says why in plain words when the registry refuses, and writes nothing', async () => {
    const cases: [RegistryAnswer, string][] = [
      [{ ok: true, status: 503, body: { error: 'not_offered', message: 'x' } }, MODELS_WORDS.notOffered],
      [{ ok: true, status: 429, body: { error: 'rate_limited' } }, MODELS_WORDS.tooMany],
      [{ ok: true, status: 400, body: { error: 'odd', message: 'The <b>registry</b>\u0007 says no' } }, 'The <b>registry</b>  says no'],
      [{ ok: false, reason: 'offline' }, 'cookrew.dev did not answer.'],
      [{ ok: false, reason: 'no_account' }, 'Sign in on this computer first.'],
      [{ ok: true, status: 201, body: { pass: 7 } }, MODELS_WORDS.unreadable]
    ]
    for (const [reply, why] of cases) {
      const w = world({ post: () => reply })
      expect(await w.models.enable(), why).toEqual({ ok: false, why })
      expect(w.written).toEqual([])
    }
  })

  it('a pass Magpie would not take is revoked again, and the writer’s words are the answer', async () => {
    watchErrors()
    const w = world({ write: { ok: false, why: 'Magpie is not installed on this computer.' } })
    expect(await w.models.enable()).toEqual({ ok: false, why: 'Magpie is not installed on this computer.' })
    expect(w.calls).toEqual(['POST /v2/me/official-models', 'write', 'DELETE /v2/me/official-models'])
    expect(errors.join('\n')).not.toContain(PASS)
  })
})

describe('disable', () => {
  it('takes the provider out of Magpie, revokes the pass, refreshes the catalog', async () => {
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS } })
    expect(await w.models.disable()).toEqual({ ok: true, value: { on: false, models: [], renewsAt: null } })
    expect(w.calls).toEqual(['remove', 'catalog', 'DELETE /v2/me/official-models'])
  })

  it('off here even when cookrew.dev cannot be told (and says so), and the log never holds the pass', async () => {
    watchErrors()
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, del: { ok: false, reason: 'offline' } })
    expect(await w.models.disable()).toEqual({ ok: false, why: MODELS_WORDS.revokeLater })
    expect(w.held()).toBeNull()
    expect(errors.some((line) => line.includes('could not be revoked'))).toBe(true)
    expect(errors.join('\n')).not.toContain(PASS)
  })
})

describe('renewIfDue', () => {
  it('renews one it cannot read', async () => {
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: 'not-a-pass' } })
    expect(await w.models.renewIfDue()).toBe('renewed')
    expect(w.calls).toEqual(['POST /v2/me/official-models', 'write', 'catalog'])
  })

  it('is off when no pass is held, and failed when the registry says no', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await world().models.renewIfDue()).toBe('off')
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: 'x' }, post: () => ({ ok: true, status: 503, body: { error: 'not_offered' } }) })
    expect(await w.models.renewIfDue()).toBe('failed')
    expect(w.held()?.pass).toBe('x')
  })

  it('reads a pass’s renewal time from its claims, in seconds', () => {
    expect(passRenewsAt(`${b64({ iat: 1_000, exp: 1_000 + 86_400 })}.x`)).toBe((1_000 + 86_400) * 1000 - (86_400 * 1000) / 4)
    expect(passRenewsAt('nope')).toBeNull()
    expect(passRenewsAt(`${b64({ iat: 1, exp: 'soon' })}.x`)).toBeNull()
  })
})

describe('usage', () => {
  it('asks the gateway with the pass, and answers what it spent', async () => {
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS } })
    expect(await w.models.usage()).toEqual({ ok: true, value: { usedCredit: 1_200_000, dailyCredit: 14_000_000, paused: false } })
    expect(w.gatewayCalls).toEqual([{ url: 'https://models.cookrew.dev/cookrew/usage', auth: `Bearer ${PASS}` }])
  })

  it('the gateway’s refusals are sentences of this app', async () => {
    const reply = (status: number, body: unknown) => (): Response | Promise<Response> => new Response(JSON.stringify(body), { status })
    const cases: [ReturnType<typeof reply>, string][] = [
      [reply(401, { error: 'unauthenticated', message: 'bad pass' }), MODELS_WORDS.passRefused],
      [reply(429, { error: 'global_daily_limit' }), MODELS_WORDS.paused],
      [reply(429, { error: 'user_daily_limit' }), MODELS_WORDS.limit],
      [reply(502, { error: 'upstream_unavailable', message: 'down \u0000now' }), 'down  now'],
      [reply(200, { usedCredit: 'lots' }), MODELS_WORDS.unreadable],
      [() => Promise.reject(new Error('ECONNREFUSED')), MODELS_WORDS.gatewayDown]
    ]
    for (const [gateway, why] of cases) {
      const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS }, gateway })
      expect(await w.models.usage(), why).toEqual({ ok: false, why })
    }
  })

  it('is off with no pass, and never asks the gateway', async () => {
    const w = world()
    expect(await w.models.usage()).toEqual({ ok: false, why: MODELS_WORDS.off })
    expect(w.gatewayCalls).toEqual([])
  })
})

describe('status', () => {
  it('is what Magpie holds here, the pass never in it', () => {
    const w = world({ held: { origin: 'https://models.cookrew.dev', models: ['m'], pass: PASS } })
    const status = w.models.status()
    expect(status).toEqual({ on: true, models: ['m'], renewsAt: passRenewsAt(PASS) })
    expect(world().models.status()).toEqual({ on: false, models: [], renewsAt: null })
  })
})
