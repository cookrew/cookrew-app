// THE MAC'S TURN CREDENTIALS (main/rtc-turn.ts): asked of the node this Mac
// holds its line at, on a caller pass and never the account session, cached,
// and nothing at all when anything is missing — the answer is then today's.
import { describe, expect, it } from 'vitest'
import { createRtcTurn, type RtcTurnPass } from '../src/main/rtc-turn'

const NODE = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }
const PASS: RtcTurnPass = { token: 'claims.sig', origin: NODE.origin, jti: 'j1' }
const GRANT = {
  iceServers: [
    {
      urls: ['stun:relay-hkg.cookrew.dev:3478', 'turn:relay-hkg.cookrew.dev:3478?transport=udp', 'turns:relay-hkg.cookrew.dev:5349?transport=tcp'],
      username: '1764400000:tag',
      credential: 'cred'
    }
  ],
  username: '1764400000:tag',
  credential: 'cred',
  ttlSeconds: 900
}

interface Seen {
  readonly url: string
  readonly init: RequestInit
}

const harness = (over: { node?: typeof NODE | null; pass?: RtcTurnPass | null; status?: number } = {}) => {
  const seen: Seen[] = []
  const dropped: string[] = []
  let passAsks = 0
  const turn = createRtcTurn({
    node: () => (over.node === undefined ? NODE : over.node),
    pass: async () => {
      passAsks += 1
      return over.pass === undefined ? PASS : over.pass
    },
    drop: (node, jti) => void dropped.push(`${node}/${jti}`),
    http: async (url, init) => {
      seen.push({ url, init })
      return new Response(JSON.stringify(GRANT), { status: over.status ?? 200 })
    },
    now: () => 0
  })
  return { turn, seen, dropped, passAsks: () => passAsks }
}

describe('createRtcTurn', () => {
  it('asks the node with the caller pass alone, and keeps one plain-UDP TURN url', async () => {
    const { turn, seen } = harness()
    expect(await turn.servers()).toEqual({
      node: 'hkg-1',
      iceServers: [{ urls: ['turn:relay-hkg.cookrew.dev:3478?transport=udp'], username: '1764400000:tag', credential: 'cred' }]
    })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe('https://relay-hkg.cookrew.dev/v1/turn')
    expect(seen[0].init.method).toBe('GET')
    expect(seen[0].init.redirect).toBe('error')
    // The pass, in the relay's own header, and nothing else that could be a credential.
    expect(seen[0].init.headers).toEqual({ 'x-cookrew-session': 'claims.sig' })
  })

  it('reuses what it has: one ask of the node for many answers', async () => {
    const { turn, seen } = harness()
    await turn.servers()
    await turn.servers()
    expect(seen).toHaveLength(1)
  })

  it('is nothing, and asks nothing, with no node line held', async () => {
    const { turn, seen, passAsks } = harness({ node: null })
    expect(await turn.servers()).toBeNull()
    expect(passAsks()).toBe(0)
    expect(seen).toHaveLength(0)
  })

  it('is nothing with no pass, or a pass for another origin than the node line', async () => {
    const none = harness({ pass: null })
    expect(await none.turn.servers()).toBeNull()
    expect(none.seen).toHaveLength(0)
    const elsewhere = harness({ pass: { ...PASS, origin: 'https://relay-ore.cookrew.dev' } })
    expect(await elsewhere.turn.servers()).toBeNull()
    expect(elsewhere.seen).toHaveLength(0)
  })

  it('lets go of a pass the node refuses (401), and is nothing', async () => {
    const { turn, dropped } = harness({ status: 401 })
    expect(await turn.servers()).toBeNull()
    expect(dropped).toEqual(['hkg-1/j1'])
  })

  it('never throws: a node that cannot be reached is nothing', async () => {
    const turn = createRtcTurn({
      node: () => NODE,
      pass: async () => PASS,
      drop: () => undefined,
      http: async () => Promise.reject(new TypeError('fetch failed'))
    })
    expect(await turn.servers()).toBeNull()
  })
})
