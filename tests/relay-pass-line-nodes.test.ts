import { describe, expect, it } from 'vitest'
import { NODE_LIST_BODY_MAX, RELAY_NODES_PATH, askRelayNodes, readRelayNodeList } from '../src/main/relay-pass-line-nodes'
import type { PassAsk } from '../src/main/relay-pass-line-cache'
import { answer } from './support/relay-pass-line-kit'

/**
 * WHICH RELAYS THERE ARE, AS THE REGISTRY LISTS THEM (GET /v2/me/relay-nodes).
 *
 * The desktop's half: asked through the accounts class like a pass, read
 * strictly, sorted by id. The origins it reads are never dialled (each pass
 * names its own, relay-pass-line-cache.ts · readLinePass); they are checked as
 * strictly anyway, so nothing loose is ever carried further.
 */

const HKG = 'https://relay-hkg.cookrew.dev'
const TYO = 'https://relay-tyo.cookrew.dev'

describe('readRelayNodeList', () => {
  it('reads { nodes: [{ id, origin }] }, sorted by id', () => {
    const body = { nodes: [{ id: 'tyo-1', origin: TYO }, { id: 'hkg-1', origin: HKG }] }
    expect(readRelayNodeList(body)).toEqual([
      { id: 'hkg-1', origin: HKG },
      { id: 'tyo-1', origin: TYO }
    ])
  })

  it.each([
    ['a bad id', { id: 'HKG.evil', origin: HKG }],
    ['plain http', { id: 'x-1', origin: 'http://relay.example' }],
    ['an origin with a path', { id: 'x-1', origin: `${HKG}/x` }],
    ['an origin with a trailing slash', { id: 'x-1', origin: `${HKG}/` }],
    ['plain-http loopback (the app never takes it)', { id: 'x-1', origin: 'http://127.0.0.1:9000' }],
    ['no origin', { id: 'x-1' }],
    ['not an object', 'x-1']
  ])('drops an entry with %s', (_why, entry) => {
    expect(readRelayNodeList({ nodes: [entry, { id: 'hkg-1', origin: HKG }] })).toEqual([{ id: 'hkg-1', origin: HKG }])
  })

  it('keeps the first entry for an id listed twice', () => {
    expect(readRelayNodeList({ nodes: [{ id: 'hkg-1', origin: HKG }, { id: 'hkg-1', origin: TYO }] })).toEqual([{ id: 'hkg-1', origin: HKG }])
  })

  it.each([
    ['null', null],
    ['an array', []],
    ['no nodes', {}],
    ['nodes that are not a list', { nodes: 'hkg-1' }]
  ])('is null for %s', (_why, body) => {
    expect(readRelayNodeList(body)).toBeNull()
  })
})

describe('askRelayNodes', () => {
  const asking = (respond: () => ReturnType<PassAsk>) => {
    const calls: RequestInit[] = []
    const ask: PassAsk = (init) => {
      calls.push(init)
      return respond()
    }
    return { ask, calls }
  }

  it('asks once, by GET, following no redirect, and answers the list', async () => {
    const { ask, calls } = asking(async () => ({ ok: true, response: answer(200, { nodes: [{ id: 'hkg-1', origin: HKG }] }) }))
    expect(await askRelayNodes(ask)).toEqual({ kind: 'nodes', nodes: [{ id: 'hkg-1', origin: HKG }] })
    expect(calls).toEqual([{ method: 'GET', redirect: 'error' }])
    expect(RELAY_NODES_PATH).toBe('/v2/me/relay-nodes')
  })

  it('is off on a 404: no relays at this registry, or one from before the list', async () => {
    const { ask } = asking(async () => ({ ok: true, response: answer(404, { error: 'not_found' }) }))
    expect(await askRelayNodes(ask)).toEqual({ kind: 'off' })
  })

  it.each([
    ['a 401', async () => ({ ok: true as const, response: answer(401, {}) }), 'status:401'],
    ['a 429', async () => ({ ok: true as const, response: answer(429, {}) }), 'status:429'],
    ['no session', async () => ({ ok: false as const, reason: 'session-expired' }), 'session-expired'],
    ['an unreadable 200', async () => ({ ok: true as const, response: answer(200, 'not json') }), 'unreadable'],
    ['an oversized 200', async () => ({ ok: true as const, response: answer(200, 'x'.repeat(NODE_LIST_BODY_MAX + 1)) }), 'unreadable'],
    [
      'a thrown fetch',
      async () => {
        throw new TypeError('fetch failed')
      },
      'TypeError'
    ]
  ])('has failed on %s, and says why', async (_why, respond, reason) => {
    const { ask } = asking(respond as () => ReturnType<PassAsk>)
    expect(await askRelayNodes(ask)).toEqual({ kind: 'failed', reason })
  })
})
