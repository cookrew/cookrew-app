import { describe, expect, it, vi } from 'vitest'
import { createCallerPasses, CALLER_PASS_REUSE_UNTIL, type CallerPassAsk } from '../src/renderer/src/path/relay-caller-pass'
import { readNodeOrigin } from '../src/renderer/src/path/relay-node-origin'
import { NODE, NODE_ORIGIN, PASS_LIFE_MS, claimsToken, passAnswer } from './support/console-relay-pass-fixture'

/**
 * THE CONSOLE'S CALLER PASSES (src/renderer/src/path/relay-caller-pass.ts):
 * one per standalone relay node, minted on demand with the console session,
 * reused until 80% of its life, asked for once however many wait, backed off
 * on a busy registry, and let go when the node refuses it. (The desktop's own
 * caller passes are src/main/relay-caller-pass.ts, tested elsewhere.)
 */

const ORIGIN = NODE_ORIGIN
const LIFE_MS = PASS_LIFE_MS
const minted = (at: number, body: Record<string, unknown> = {}, node = NODE): Response => passAnswer(at, body, node)

const world = (answer: (at: number, asked: number) => Response | Promise<Response> | null) => {
  const clock = { at: 1_000_000 }
  let asked = 0
  const ask = vi.fn<CallerPassAsk>(async () => answer(clock.at, ++asked))
  const passes = createCallerPasses({ ask, now: () => clock.at, random: () => 1 })
  return { clock, ask, passes }
}

describe('a caller pass, per node', () => {
  it('is minted on demand, as a caller, for that node, and reused while it is young', async () => {
    const { ask, passes } = world((at) => minted(at))
    const first = await passes.get(NODE, ORIGIN)
    expect(first).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    expect(ask).toHaveBeenCalledWith({ node: NODE, role: 'caller' })
    expect(await passes.get(NODE, ORIGIN)).toBe(first)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('is asked for again from 80% of its life on, by this page’s clock', async () => {
    const { clock, ask, passes } = world((at) => minted(at))
    const first = await passes.get(NODE, ORIGIN)
    clock.at += LIFE_MS * CALLER_PASS_REUSE_UNTIL - 1
    expect(await passes.get(NODE, ORIGIN)).toBe(first)
    clock.at += 1
    const second = await passes.get(NODE, ORIGIN)
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(CALLER_PASS_REUSE_UNTIL).toBe(0.8)
  })

  it('is asked for once however many wait on it (single flight)', async () => {
    let release: (response: Response) => void = () => undefined
    const { clock, ask, passes } = world(() => new Promise<Response>((resolve) => (release = resolve)))
    const waiting = [passes.get(NODE, ORIGIN), passes.get(NODE, ORIGIN), passes.get(NODE, ORIGIN)]
    await Promise.resolve()
    release(minted(clock.at))
    const got = await Promise.all(waiting)
    expect(new Set(got).size).toBe(1)
    expect(got[0]).not.toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('keeps one pass per node: another node asks for its own', async () => {
    const { ask, passes } = world((at, asked) => minted(at, {}, asked === 1 ? NODE : 'tyo-1'))
    expect(await passes.get(NODE, ORIGIN)).not.toBeNull()
    expect(await passes.get('tyo-1', ORIGIN)).not.toBeNull()
    expect(ask).toHaveBeenNthCalledWith(2, { node: 'tyo-1', role: 'caller' })
  })

  it('waits as long as a 429 says, then asks again', async () => {
    const { clock, ask, passes } = world((at, asked) =>
      asked === 1 ? new Response('{"error":"rate_limited"}', { status: 429, headers: { 'retry-after': '60' } }) : minted(at)
    )
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    clock.at += 59_000
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
    clock.at += 1_000
    expect(await passes.get(NODE, ORIGIN)).not.toBeNull()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('backs off on 5xx and on no answer, longer each time', async () => {
    const { clock, ask, passes } = world((_at, asked) => {
      if (asked === 1) return new Response('', { status: 502 })
      throw new TypeError('Failed to fetch')
    })
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    clock.at += 4_999
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
    clock.at += 1
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(2)
    // Doubled: 10 s now.
    clock.at += 9_999
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(2)
    clock.at += 1
    await passes.get(NODE, ORIGIN)
    expect(ask).toHaveBeenCalledTimes(3)
  })

  it('is let go when the node refuses it, and the next ask mints a new one', async () => {
    const { ask, passes } = world((at) => minted(at))
    const first = (await passes.get(NODE, ORIGIN)) as string
    passes.drop(NODE, 'some-other-pass')
    expect(await passes.get(NODE, ORIGIN)).toBe(first)
    passes.drop(NODE, first)
    const second = await passes.get(NODE, ORIGIN)
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('takes no pass for another node, role or origin, or one that is not a caller pass for this node', async () => {
    const bad = [
      { node: 'tyo-1' },
      { role: 'line' },
      { origin: 'https://relay-evil.example' },
      { exp: 1 },
      { pass: 'not a pass' },
      { pass: claimsToken({ scope: 'session', aud: `relay:${NODE}`, role: 'caller', iat: 1, exp: 600_001 }), exp: 600_001 },
      { pass: claimsToken({ scope: 'relay', aud: 'relay:tyo-1', role: 'caller', iat: 1, exp: 600_001 }), exp: 600_001 },
      { pass: claimsToken({ scope: 'relay', aud: `relay:${NODE}`, role: 'line', iat: 1, exp: 600_001 }), exp: 600_001 }
    ]
    for (const body of bad) {
      const { passes } = world((at) => minted(at, body))
      expect(await passes.get(NODE, ORIGIN)).toBeNull()
    }
  })

  it('asks nothing while signed out, and waits for nothing then either', async () => {
    let signedIn = false
    const { ask, passes } = world((at) => (signedIn ? minted(at) : null))
    expect(await passes.get(NODE, ORIGIN)).toBeNull()
    signedIn = true
    expect(await passes.get(NODE, ORIGIN)).not.toBeNull()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('forgets every pass on clear, and a pass asked for before it is not kept', async () => {
    let release: (response: Response) => void = () => undefined
    const { clock, ask, passes } = world((at, asked) => (asked === 1 ? new Promise<Response>((resolve) => (release = resolve)) : minted(at)))
    const before = passes.get(NODE, ORIGIN)
    await Promise.resolve()
    passes.clear()
    release(minted(clock.at))
    expect(await before).toBeNull()
    expect(await passes.get(NODE, ORIGIN)).not.toBeNull()
    expect(ask).toHaveBeenCalledTimes(2)
  })
})

describe('a node’s origin', () => {
  it('is an exact https origin, or a loopback http one (a test’s node)', () => {
    expect(readNodeOrigin('https://relay-hkg.cookrew.dev')).toBe('https://relay-hkg.cookrew.dev')
    expect(readNodeOrigin('https://relay-hkg.cookrew.dev:8443')).toBe('https://relay-hkg.cookrew.dev:8443')
    expect(readNodeOrigin('http://127.0.0.1:4100')).toBe('http://127.0.0.1:4100')
    expect(readNodeOrigin('http://localhost:4100')).toBe('http://localhost:4100')
  })

  it('is nothing else', () => {
    for (const raw of [
      'https://relay-hkg.cookrew.dev/',
      'https://relay-hkg.cookrew.dev/api',
      'https://relay-hkg.cookrew.dev?x=1',
      'https://user@relay-hkg.cookrew.dev',
      'https://RELAY-HKG.cookrew.dev',
      'https://relay-hkg.cookrew.dev:443',
      'https://relay-hkg.cookrew.dev.',
      'http://relay-hkg.cookrew.dev',
      'ws://relay-hkg.cookrew.dev',
      ' https://relay-hkg.cookrew.dev',
      '',
      42,
      null
    ]) {
      expect(readNodeOrigin(raw)).toBeNull()
    }
  })
})
