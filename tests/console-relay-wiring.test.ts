import { afterEach, describe, expect, it, vi } from 'vitest'
import { relayPassAsk, wireRelayNodes } from '../src/renderer/src/console/relay-node-wiring'
import { noteRelayNodes, relayNodeFor, resetRelayNodesForTests } from '../src/renderer/src/path/relay-node-book'
import { NODE, NODE_ORIGIN, passAnswer } from './support/console-relay-pass-fixture'

/**
 * THE CONSOLE'S HALF OF RELAY NODES (console/relay-node-wiring.ts): a caller
 * pass is asked of the registry with the console session as a Bearer, at the
 * API host and nowhere else; the router takes nodes on the page's own list
 * only; signing out lets go of every pass and every node.
 */

const API = 'https://api.cookrew.dev'
const M = '11111111-1111-4111-8111-111111111111'

afterEach(() => {
  resetRelayNodesForTests()
})

describe('asking for a caller pass', () => {
  it('posts { node, role: caller } to the API host with the console session as a Bearer, and no cookie', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => passAnswer(1))
    const ask = relayPassAsk({ apiOrigin: API, token: async () => 'console-session', fetchImpl })
    const answer = await ask({ node: NODE, role: 'caller' })
    expect(answer?.status).toBe(201)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(`${API}/v2/me/relay-pass`)
    expect(init).toMatchObject({ method: 'POST', mode: 'cors', credentials: 'omit', redirect: 'error', body: JSON.stringify({ node: NODE, role: 'caller' }) })
    expect(init?.headers).toEqual({ authorization: 'Bearer console-session', 'content-type': 'application/json' })
  })

  it('asks nothing when there is no session', async () => {
    const fetchImpl = vi.fn(async () => passAnswer(1))
    expect(await relayPassAsk({ apiOrigin: API, token: async () => null, fetchImpl })({ node: NODE, role: 'caller' })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('the console’s relay nodes', () => {
  const session = () => {
    const listeners = new Set<() => void>()
    let status: 'signed-in' | 'signed-out' = 'signed-in'
    return {
      fresh: async () => (status === 'signed-in' ? 'console-session' : null),
      get: () => ({ status }) as never,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      signOut: () => {
        status = 'signed-out'
        for (const listener of listeners) listener()
      }
    }
  }

  it('takes the nodes on the page’s list, and lets go of them on sign-out', () => {
    const held = session()
    wireRelayNodes({ apiOrigin: API, relayOrigins: [NODE_ORIGIN], session: held })
    noteRelayNodes([{ id: M, name: 'Mac', nodes: [{ id: NODE, origin: NODE_ORIGIN }] }])
    expect(relayNodeFor(M)?.node).toEqual({ id: NODE, origin: NODE_ORIGIN })
    held.signOut()
    expect(relayNodeFor(M)).toBeNull()
  })

  it('takes none on a page built with no relay list', () => {
    wireRelayNodes({ apiOrigin: API, relayOrigins: [], session: session() })
    noteRelayNodes([{ id: M, name: 'Mac', nodes: [{ id: NODE, origin: NODE_ORIGIN }] }])
    expect(relayNodeFor(M)).toBeNull()
  })
})
