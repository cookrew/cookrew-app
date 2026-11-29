import { describe, expect, it, vi } from 'vitest'
import { consoleCloudSandboxes } from '../src/renderer/src/console/console-cloud-sandboxes'
import { SANDBOX_ORDER_WORDS as COPY } from '../src/shared/cloud-words'

const id = 'AAAAAAAAAAAAAAAAAAAAAA'
const offer = { account: 'cookrew-cloud', deviceId: 'host', name: 'Solis\u0000<b>Cloud</b>', official: true, online: true, sandboxes: { free: 1, capacity: 4, lifetimeMs: 86_400_000 } }
const order = { id, user: 'test', provider: { account: 'cookrew-cloud', deviceId: 'host' }, name: 'Cloud sandbox', state: 'queued', createdAt: 0, endsAt: 86_400_000 }

describe('console cloud sandbox transport', () => {
  it('uses the console session for all four routes and parses their results', async () => {
    const registry = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: { providers: [offer, null] } })
      .mockResolvedValueOnce({ status: 200, body: { orders: [order, null] } })
      .mockResolvedValueOnce({ status: 201, body: order })
      .mockResolvedValueOnce({ status: 204, body: null })
    const session = { fresh: vi.fn().mockResolvedValue('session'), refused: vi.fn() }
    const cloud = consoleCloudSandboxes(registry, session)
    expect(await cloud.providers()).toMatchObject({ ok: true, value: [{ name: 'Solis <b>Cloud</b>' }] })
    expect(await cloud.orders()).toMatchObject({ ok: true, value: [{ id }] })
    expect(await cloud.order({ provider: 'host', firstTask: '  Read the README  ' })).toMatchObject({ ok: true, value: { id } })
    expect(await cloud.end(id)).toEqual({ ok: true, value: null })
    const auth = { authorization: 'Bearer session' }
    expect(registry.mock.calls).toEqual([
      ['GET', '/v2/providers', undefined, auth],
      ['GET', '/v2/me/cloud-sandboxes', undefined, auth],
      ['POST', '/v2/me/cloud-sandboxes', { provider: 'host', firstTask: 'Read the README' }, auth],
      ['DELETE', `/v2/me/cloud-sandboxes/${id}`, undefined, auth]
    ])
    expect(session.fresh).toHaveBeenCalledTimes(4)
  })

  it.each([[409, COPY.limit], [503, COPY.full], [404, COPY.gone]])('maps HTTP %s to the existing refusal', async (status, why) => {
    const cloud = consoleCloudSandboxes(vi.fn().mockResolvedValue({ status, body: {} }), { fresh: async () => 'session', refused: vi.fn() })
    expect(await cloud.order({ provider: 'host' })).toEqual({ ok: false, why })
  })

  it('never sends a request without a session and tells the session about a 401', async () => {
    const registry = vi.fn().mockResolvedValue({ status: 401, body: null })
    const session = { fresh: vi.fn().mockResolvedValueOnce(null).mockResolvedValue('session'), refused: vi.fn() }
    const cloud = consoleCloudSandboxes(registry, session)
    expect(await cloud.orders()).toMatchObject({ ok: false })
    expect(registry).not.toHaveBeenCalled()
    expect(await cloud.orders()).toMatchObject({ ok: false })
    expect(session.refused).toHaveBeenCalledOnce()
  })
})
