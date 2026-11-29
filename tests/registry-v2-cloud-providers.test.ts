import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { offersOf, readProviderDevices } from '../registry/src/v2-cloud'
import { MODELS_ORIGIN, MODELS_PROVIDER_NAME, OFFICIAL_MODELS, OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_CAPACITY, SANDBOX_LIFETIME_MS, type ProviderOffer } from '../src/shared/cloud'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * PROVIDERS (Cookrew Cloud): only a proved machine of an account the registry
 * names as a provider may offer, read its orders or move them. What a user
 * reads of an offer is the offer; what a provider reads is its orders, never
 * the user's account.
 */

let world: CloudWorld
let provider: Signed
beforeAll(async () => {
  world = await cloudWorld({ cloud: { providers: [OFFICIAL_PROVIDER_ACCOUNT, 'acme-cloud'] } })
  provider = await world.provider()
})
afterAll(async () => {
  await world.close()
  forgetGrantRests()
})

const providerRoutes = (id: string): [string, string, unknown][] => [
  ['PUT', '/v2/provider/offer', fullOffer()],
  ['GET', '/v2/provider/orders', undefined],
  ['POST', `/v2/provider/orders/${id}/state`, { state: 'starting' }],
  ['POST', `/v2/provider/orders/${id}/join-code`, {}]
]

describe('who is a provider', () => {
  it('a stranger account is refused every provider route: 403 not_provider', async () => {
    const stranger = await world.host()
    for (const [method, p, body] of providerRoutes('x'.repeat(22))) {
      const res = await world.call(method, p, body, bearer(stranger.token))
      expect(res.status, `${method} ${p}`).toBe(403)
      expect(await errorOf(res)).toBe('not_provider')
    }
  })

  it('a provisioned desktop of the provider account that has not proved itself is refused', async () => {
    const code = await world.codeFor(provider.token, { current: PASSWORD })
    // The spare is on --provider-devices; joined by a code, it is no proved machine yet.
    const unproved = await world.joined(provider, code, world.machines.spare)
    expect(world.v2.accounts.get(OFFICIAL_PROVIDER_ACCOUNT)?.devices.find((d) => d.id === unproved.deviceId)?.machine).toBeUndefined()
    const res = await world.offer(unproved)
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toBe('not_provider')
  })

  it('a proved machine of the provider account that is not provisioned by id is refused', async () => {
    const code = await world.codeFor(provider.token, { current: PASSWORD })
    const stray = await world.joined(provider, code, device('desktop', 'Stray'))
    world.v2.accounts.trustMachine(OFFICIAL_PROVIDER_ACCOUNT, stray.deviceId)
    expect(world.v2.accounts.get(OFFICIAL_PROVIDER_ACCOUNT)?.devices.find((d) => d.id === stray.deviceId)?.machine).toBe(true)
    for (const [method, p, body] of providerRoutes('x'.repeat(22))) {
      const res = await world.call(method, p, body, bearer(stray.token))
      expect(res.status, `${method} ${p}`).toBe(403)
      expect(await errorOf(res)).toBe('not_provider')
    }
  })

  it('a sandbox of the provider account is refused, and so is a phone', async () => {
    const vm = await world.sandboxOf(provider)
    expect(await errorOf(await world.offer(vm))).toBe('not_provider')
    const code = await world.codeFor(provider.token, { current: PASSWORD })
    const phone = await world.joined(provider, code, device('phone', 'iPhone'))
    expect(await errorOf(await world.offer(phone))).toBe('not_provider')
  })

  it('unauthenticated without a session', async () => {
    expect((await world.call('PUT', '/v2/provider/offer', fullOffer())).status).toBe(401)
    expect((await world.call('GET', '/v2/providers')).status).toBe(401)
  })
})

describe('--provider-devices', () => {
  const a = '11111111-1111-4111-8111-111111111111'
  const b = '22222222-2222-4222-8222-222222222222'
  it('reads account=id,id,other=id into each account’s machines', () => {
    expect(readProviderDevices(`cookrew-cloud=${a},${b.toUpperCase()},acme-cloud=${a}`, ['cookrew-cloud', 'acme-cloud'])).toEqual({
      ok: true,
      devices: { 'cookrew-cloud': [a, b], 'acme-cloud': [a] }
    })
    expect(readProviderDevices('', ['cookrew-cloud'])).toEqual({ ok: true, devices: {} })
  })

  it('refuses an id before any account, an id that is none, and an account --providers does not name', () => {
    for (const bad of [a, 'cookrew-cloud=not-an-id', `stranger=${a}`, `cookrew-cloud=${a},=`]) {
      expect(readProviderDevices(bad, ['cookrew-cloud']).ok, bad).toBe(false)
    }
  })
})

describe('a provider’s name is reserved', () => {
  it('a configured provider name nobody holds here is refused on every way an account is made', async () => {
    const other = await cloudWorld({ cloud: { providers: [OFFICIAL_PROVIDER_ACCOUNT, 'free-cloud'] }, precreate: [] })
    try {
      for (const name of [OFFICIAL_PROVIDER_ACCOUNT, 'free-cloud']) {
        const signUp = await other.call('POST', '/v2/accounts', { username: name, password: PASSWORD, device: device() })
        expect(signUp.status, name).toBe(409)
        expect(await errorOf(signUp)).toBe('taken')
        const provider = other.v2.accounts.createWithProvider({ username: name, device: device(), link: { provider: 'github', subject: `s-${name}`, at: 0 } as never, email: null })
        expect(provider, name).toEqual({ ok: false, reason: 'taken' })
        // The sign-up sheet never calls it free.
        expect((await other.call('HEAD', `/v2/accounts/${name}`)).status, name).toBe(200)
      }
      // Any other name is still free to claim.
      expect((await other.call('POST', '/v2/accounts', { username: 'plain-user', password: PASSWORD, device: device() })).status).toBe(201)
    } finally {
      await other.close()
    }
  })
})

describe('PUT /v2/provider/offer', () => {
  it('answers the offer as GET /v2/providers lists it', async () => {
    const res = await world.offer(provider, fullOffer(3))
    expect(res.status).toBe(200)
    const offer = await bodyOf<ProviderOffer>(res)
    expect(offer).toEqual({
      account: OFFICIAL_PROVIDER_ACCOUNT,
      deviceId: provider.deviceId,
      name: MODELS_PROVIDER_NAME,
      official: true,
      online: false,
      sandboxes: { capacity: 3, free: 3, lifetimeMs: SANDBOX_LIFETIME_MS },
      models: { origin: MODELS_ORIGIN, models: OFFICIAL_MODELS }
    })
  })

  it('refuses a malformed offer with 400 bad_offer and keeps the one it had', async () => {
    expect((await world.offer(provider, fullOffer(2))).status).toBe(200)
    const bad: unknown[] = [
      { sandboxes: { capacity: -1, lifetimeMs: 1000 }, models: null },
      { sandboxes: { capacity: 1.5, lifetimeMs: SANDBOX_LIFETIME_MS }, models: null },
      { sandboxes: { capacity: 1, lifetimeMs: SANDBOX_LIFETIME_MS + 1 }, models: null },
      { sandboxes: null, models: { origin: 'http://models.example', models: ['a'] } },
      { sandboxes: null, models: { origin: MODELS_ORIGIN, models: 'DeepSeek' } },
      { sandboxes: null, models: { origin: MODELS_ORIGIN, models: Array.from({ length: 65 }, (_, i) => `m${i}`) } },
      { sandboxes: 'all' },
      {}
    ]
    for (const body of bad) {
      const res = await world.offer(provider, body as Record<string, unknown>)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(await errorOf(res)).toBe('bad_offer')
    }
    expect(world.v2.cloud.orders.offer(provider.deviceId)?.sandboxes?.capacity).toBe(2)
  })

  it('the official provider is held to its configured capacity whatever the offer claims; another provider is not', async () => {
    const res = await world.offer(provider, fullOffer(64))
    expect(res.status).toBe(200)
    expect((await bodyOf<ProviderOffer>(res)).sandboxes?.capacity).toBe(SANDBOX_CAPACITY)
    expect(world.v2.cloud.orders.offer(provider.deviceId)?.sandboxes?.capacity).toBe(SANDBOX_CAPACITY)
    const acme = await world.acme()
    const theirs = await world.call('PUT', '/v2/provider/offer', { sandboxes: { capacity: 10, lifetimeMs: 3_600_000 }, models: null }, bearer(acme.token))
    expect((await bodyOf<ProviderOffer>(theirs)).sandboxes?.capacity).toBe(10)
    expect((await world.offer(provider, fullOffer(3))).status).toBe(200)
  })

  it('another provider account is listed, not official, by its machine’s name', async () => {
    const acme = await world.acme()
    const res = await world.call('PUT', '/v2/provider/offer', { sandboxes: { capacity: 1, lifetimeMs: 3_600_000 }, models: null }, bearer(acme.token))
    expect(res.status).toBe(200)
    expect(await bodyOf<ProviderOffer>(res)).toMatchObject({ account: 'acme-cloud', name: 'Acme Box', official: false, models: null })
  })
})

describe('GET /v2/providers', () => {
  it('lists every offer to any signed-in device, a sandbox’s included', async () => {
    expect((await world.offer(provider)).status).toBe(200)
    const user = await world.host()
    const vm = await world.sandboxOf(user)
    for (const who of [user, vm]) {
      const res = await world.call('GET', '/v2/providers', undefined, bearer(who.token))
      expect(res.status).toBe(200)
      const { providers } = await bodyOf<{ providers: ProviderOffer[] }>(res)
      expect(providers.find((p) => p.deviceId === provider.deviceId)?.official).toBe(true)
    }
  })

  it('`online` is the relay’s presence and `free` is capacity less live orders', () => {
    const presence = (username: string): ReadonlyMap<string, { online: boolean; lastSeenAt: number | null }> =>
      new Map(username === OFFICIAL_PROVIDER_ACCOUNT ? [[provider.deviceId, { online: true, lastSeenAt: world.clock.now }]] : [])
    const listed = offersOf(world.v2.cloud, world.v2.accounts, presence as never).find((p) => p.deviceId === provider.deviceId)
    expect(listed?.online).toBe(true)
    const none = offersOf(world.v2.cloud, world.v2.accounts, undefined).find((p) => p.deviceId === provider.deviceId)
    expect(none?.online).toBe(false)
  })

  it('a provider machine that is revoked, or an account no longer named, is not listed', async () => {
    const other = await cloudWorld({ cloud: { providers: [OFFICIAL_PROVIDER_ACCOUNT] } })
    try {
      const official = await other.provider()
      const second = await other.spare()
      expect((await other.offer(second)).status).toBe(200)
      const user = await other.host()
      const list = async (): Promise<string[]> =>
        (await bodyOf<{ providers: ProviderOffer[] }>(await other.call('GET', '/v2/providers', undefined, bearer(user.token)))).providers.map((p) => p.deviceId)
      expect(await list()).toContain(second.deviceId)
      expect((await other.call('DELETE', `/v2/me/devices/${second.deviceId}`, { current: PASSWORD }, bearer(official.token))).status).toBe(204)
      expect(await list()).not.toContain(second.deviceId)
    } finally {
      await other.close()
    }
  })
})

describe('the provider learns nothing of the user’s account', () => {
  it('its order feed names the username, the order and the device id, and nothing else of the user', async () => {
    expect((await world.offer(provider)).status).toBe(200)
    const user = await world.host()
    const phoneCode = await world.codeFor(user.token, { current: PASSWORD })
    const phone = await world.joined(user, phoneCode, device('phone', 'Secret Phone Name'))
    const order = await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId, name: 'Lab' }, bearer(user.token))
    expect(order.status).toBe(201)
    const feed = await world.call('GET', '/v2/provider/orders', undefined, bearer(provider.token))
    expect(feed.status).toBe(200)
    const text = await feed.text()
    expect(text).toContain(user.username)
    expect(text).not.toContain(user.deviceId)
    expect(text).not.toContain(phone.deviceId)
    expect(text).not.toContain('Secret Phone Name')
    expect(text).not.toContain('Mac mini')
  })

  it('the provider’s own /v2/me lists none of the user’s devices', async () => {
    const user = await world.host()
    await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, bearer(user.token))
    const me = await (await world.call('GET', '/v2/me', undefined, bearer(provider.token))).text()
    expect(me).not.toContain(user.username)
    expect(me).not.toContain(user.deviceId)
  })

  it('provider routes are 600 an hour per device', async () => {
    const other = await cloudWorld({ cloud: { providerPerHour: 3 } })
    try {
      const official = await other.provider()
      for (let i = 0; i < 3; i++) expect((await other.call('GET', '/v2/provider/orders', undefined, bearer(official.token))).status).toBe(200)
      const res = await other.call('GET', '/v2/provider/orders', undefined, bearer(official.token))
      expect(res.status).toBe(429)
      expect(await errorOf(res)).toBe('rate_limited')
    } finally {
      await other.close()
    }
  })
})
