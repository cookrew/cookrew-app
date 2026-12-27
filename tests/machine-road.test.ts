import { describe, expect, it } from 'vitest'
import { createMachineRoad, SEALED_ROAD_KEY } from '../src/main/machine-road'
import type { SealedRequest, SealedResponse } from '../src/shared/seal2/http'

const BOX = '8e8a889c-a81b-8c3f-bac4-7bb4c6e13a48'
const MAC = '53ab5b71-1430-891d-a7ce-2e3d6f3856bc'

const answer = (status: number, text: string, headers: Record<string, string> = {}): SealedResponse =>
  ({ status, headers, body: new Response(text).body as ReadableStream<Uint8Array>, stream: {} as SealedResponse['stream'] }) as SealedResponse

function roadWith(sealedAnswer: (request: SealedRequest) => SealedResponse | Promise<SealedResponse>) {
  const sent: SealedRequest[] = []
  const road = createMachineRoad({
    sealed: async (_id, request) => {
      sent.push(request)
      return sealedAnswer(request)
    }
  })
  road.learn([{ id: BOX.toUpperCase(), sandbox: { by: 'x', at: 1 } }, { id: MAC }])
  return { road, sent }
}

describe('the road to another machine of the account', () => {
  it('takes a sandbox sealed, its placeholder key left out, and answers as a Response', async () => {
    const { road, sent } = roadWith(() => answer(200, '{"ok":true}', { 'content-type': 'application/json' }))
    const got = await road.relayed(BOX, 'api/fleet', { method: 'post', headers: { authorization: `Bearer ${SEALED_ROAD_KEY}`, accept: 'application/json' }, body: '{}' })
    expect(got.ok).toBe(true)
    if (!got.ok) return
    expect(await got.response.json()).toEqual({ ok: true })
    expect(got.response.headers.get('content-type')).toBe('application/json')
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/api/fleet', headers: { accept: 'application/json' }, body: '{}' })
    expect(sent[0].headers).not.toHaveProperty('authorization')
  })

  it('carries the ordinary machine key inside the seal', async () => {
    const { road, sent } = roadWith(() => answer(200, ''))
    await road.relayed(MAC, 'api/fleet', { headers: { authorization: 'Bearer test-key', 'accept-encoding': 'br' } })
    // What the caller reads is its own line's business; the road asks in its own name (road-inflate.test.ts).
    expect(sent).toEqual([{ method: 'GET', path: '/api/fleet', headers: { authorization: 'Bearer test-key', 'accept-encoding': 'gzip' }, body: null }])
  })

  it('keeps signed-out answers distinct from a device failing to respond', async () => {
    const road = createMachineRoad({
      accountRefusal: () => 'session-expired',
      sealed: async () => { throw new Error('A signed-out device must not open a seal') }
    })
    expect(await road.relayed(MAC, 'api/fleet')).toEqual({ ok: false, reason: 'session-expired' })
  })

  it('gives a sandbox the placeholder key, so it is never paired', () => {
    const { road } = roadWith(() => answer(200, ''))
    const keys = road.keys({ token: (id: string) => (id === MAC ? 'real' : null), ids: () => ['x'] })
    expect(keys.token(BOX)).toBe(SEALED_ROAD_KEY)
    expect(keys.token(MAC)).toBe('real')
    expect(keys.ids()).toEqual(['x'])
  })

  it('answers a bodyless status, and a sealed road that fails as offline', async () => {
    const { road } = roadWith(() => answer(304, ''))
    const got = await road.relayed(BOX, 'api/fleet')
    expect(got.ok && got.response.status).toBe(304)
    const broken = roadWith(() => {
      throw new Error('no way')
    })
    expect(await broken.road.relayed(BOX, 'api/fleet')).toEqual({ ok: false, reason: 'offline' })
  })

  it('forgets a machine the listing no longer marks as a sandbox', () => {
    const { road } = roadWith(() => answer(200, ''))
    expect(road.sealed(BOX)).toBe(true)
    road.learn([{ id: BOX }])
    expect(road.sealed(BOX)).toBe(false)
  })
})
