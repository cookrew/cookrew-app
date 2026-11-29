import { describe, expect, it } from 'vitest'
import { createCloudSandboxes, parseProviderOffer } from '../src/main/cloud/sandboxes'
import type { RegistryAnswer } from '../src/main/cloud/registry-call'
import { SANDBOX_ORDER_WORDS } from '../src/shared/cloud-words'

/**
 * CLOUD SANDBOXES FOR ANY USER (main/cloud/sandboxes.ts) over the registry's
 * user routes: the offers, an order, the orders, an end. A fake registry sees
 * every path and body.
 */

const OFFER = { account: 'cookrew-cloud', deviceId: 'prov-1', name: 'Solis-Core', official: true, online: true, sandboxes: { capacity: 4, free: 3, lifetimeMs: 86_400_000 }, models: { origin: 'https://models.cookrew.dev', models: ['DeepSeek-V4.1-Flash-HS'] } }
const ORDER = { id: 'ord-1', user: 'ann', provider: { account: 'cookrew-cloud', deviceId: 'prov-1' }, name: 'Sandbox 1', firstTask: null, state: 'queued', deviceId: null, error: null, createdAt: 1, endsAt: 2 }

function world(reply: (method: string, path: string, body: unknown) => RegistryAnswer) {
  const calls: string[] = []
  const sandboxes = createCloudSandboxes({
    registry: async (pathname, init = {}) => {
      const method = init.method ?? 'GET'
      calls.push(`${method} ${pathname}${init.body !== undefined ? ` ${JSON.stringify(init.body)}` : ''}`)
      return reply(method, pathname, init.body)
    }
  })
  return { sandboxes, calls }
}

describe('providers', () => {
  it('lists the offers it can read, and drops the rest', async () => {
    const w = world(() => ({ ok: true, status: 200, body: { providers: [OFFER, { account: 'x' }, { ...OFFER, deviceId: 'prov-2', sandboxes: null, models: 'many' }] } }))
    const answer = await w.sandboxes.providers()
    expect(answer.ok && answer.value.map((p) => [p.deviceId, p.sandboxes?.free ?? null, p.models])).toEqual([['prov-1', 3, OFFER.models], ['prov-2', null, null]])
    expect(w.calls).toEqual(['GET /v2/providers'])
  })

  it('an offer’s name is made safe to show', () => {
    expect(parseProviderOffer({ ...OFFER, name: 'Solis\u0000<img src=x>' })?.name).toBe('Solis <img src=x>')
    expect(parseProviderOffer({ ...OFFER, sandboxes: { capacity: 4, free: -1, lifetimeMs: 1 } })?.sandboxes).toBeNull()
  })
})

describe('order', () => {
  it('orders from the provider named, with a name and a first task when given', async () => {
    const w = world(() => ({ ok: true, status: 201, body: ORDER }))
    const answer = await w.sandboxes.order({ provider: 'prov-1', name: ' My box ', firstTask: ' Fix the tests ' })
    expect(answer.ok && answer.value.id).toBe('ord-1')
    expect(w.calls).toEqual(['POST /v2/me/cloud-sandboxes {"provider":"prov-1","name":"My box","firstTask":"Fix the tests"}'])
  })

  it('asks nothing for an order it cannot send', async () => {
    const w = world(() => ({ ok: true, status: 201, body: ORDER }))
    for (const input of [null, 'prov-1', { provider: '' }, { provider: 'p/../x' }, { provider: 'prov-1', name: 7 }]) {
      expect((await w.sandboxes.order(input)).ok, JSON.stringify(input)).toBe(false)
    }
    expect(w.calls).toEqual([])
  })

  it('the registry’s refusals are this app’s sentences', async () => {
    const cases: [RegistryAnswer, string][] = [
      [{ ok: true, status: 409, body: { error: 'limit', message: 'x' } }, SANDBOX_ORDER_WORDS.limit],
      [{ ok: true, status: 503, body: { error: 'full' } }, SANDBOX_ORDER_WORDS.full],
      [{ ok: true, status: 404, body: { error: 'not_found' } }, SANDBOX_ORDER_WORDS.gone],
      [{ ok: true, status: 403, body: { error: 'sandbox_device' } }, SANDBOX_ORDER_WORDS.sandboxDevice],
      [{ ok: true, status: 400, body: { error: 'bad', message: 'Name\u0007 too long' } }, 'Name  too long'],
      [{ ok: true, status: 201, body: { id: 'x' } }, SANDBOX_ORDER_WORDS.unreadable],
      [{ ok: false, reason: 'offline' }, 'cookrew.dev did not answer.']
    ]
    for (const [reply, why] of cases) {
      expect(await world(() => reply).sandboxes.order({ provider: 'prov-1' }), why).toEqual({ ok: false, why })
    }
  })
})

describe('orders and end', () => {
  it('lists the orders it can read', async () => {
    const w = world(() => ({ ok: true, status: 200, body: { orders: [ORDER, { id: 'bad' }, { ...ORDER, id: 'ord-2', state: 'failed', error: 'No room\u0000 left' }] } }))
    const answer = await w.sandboxes.orders()
    expect(answer.ok && answer.value.map((o) => [o.id, o.state, o.error])).toEqual([['ord-1', 'queued', null], ['ord-2', 'failed', 'No room  left']])
    expect(w.calls).toEqual(['GET /v2/me/cloud-sandboxes'])
  })

  it('ends one: the order as ending, or nothing for one already ended', async () => {
    const ending = world(() => ({ ok: true, status: 202, body: { ...ORDER, state: 'ending' } }))
    const answer = await ending.sandboxes.end('ord-1')
    expect(answer.ok && answer.value?.state).toBe('ending')
    expect(ending.calls).toEqual(['DELETE /v2/me/cloud-sandboxes/ord-1'])
    expect(await world(() => ({ ok: true, status: 204, body: null })).sandboxes.end('ord-1')).toEqual({ ok: true, value: null })
  })

  it('refuses an id that is not an order’s, asking nothing', async () => {
    const w = world(() => ({ ok: true, status: 204, body: null }))
    for (const id of ['', '../me', 'a/b', 7, 'x'.repeat(65)]) expect(await w.sandboxes.end(id)).toEqual({ ok: false, why: SANDBOX_ORDER_WORDS.notOrder })
    expect(w.calls).toEqual([])
  })
})
