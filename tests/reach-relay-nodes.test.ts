import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Accounts } from '../src/main/account-v2'
import { REACH_NODES_MAX, createReachPublisher, type PublishedReach, type ReachNode, type ReachPublisherDeps } from '../src/main/reach'
import { readReach } from '../registry/src/v2-reach'
import { fakeAccount } from './support/idv2'

/**
 * THE NODE LINES THIS MAC HOLDS, CARRIED WITH ITS REACH CARD.
 *
 * `nodes: [{ id, origin }]` rides BESIDE the signed card, as `trusted` does:
 * the signature covers what it always covered (registry/src/v2-reach.ts ·
 * cardOf), so an older registry still takes the card and ignores the field,
 * and a newer one keeps only what it vouches for (v2-reach-nodes.ts). A node
 * is listed only while its line is actually held, and a line coming up or
 * going down is a change worth publishing.
 */

const AT = 1_800_000_000_000
const FP = 'a'.repeat(64)
const HKG: ReachNode = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }

const account = fakeAccount()
const lan = [{ url: 'https://192.168.1.24:8643/?token=t', kind: 'lan', host: '192.168.1.24' }]

const publisher = (over: Partial<ReachPublisherDeps> = {}) => {
  const sent: PublishedReach[] = []
  const deps: ReachPublisherDeps = {
    account: () => account,
    endpoints: () => lan,
    certFp: () => FP,
    relay: () => false,
    workspaces: () => [],
    register: async (_workspaces, reach) => void (reach && sent.push(reach)),
    now: () => AT,
    ...over
  }
  return { sent, publisher: createReachPublisher(deps) }
}

describe('the reach publisher and the node lines', () => {
  it('sends the held node lines beside the card, outside what is signed', async () => {
    const { sent, publisher: p } = publisher({ nodes: () => [HKG] })
    expect(await p.publish('boot')).toBe('published')
    expect(sent[0].nodes).toEqual([HKG])
    expect(sent[0].reach).not.toHaveProperty('nodes')
    // The registry's own reader takes the card exactly as before: the signature never covered nodes.
    expect(readReach(account.deviceId, account.publicKeyJwk as Record<string, string>, { reach: sent[0].reach, sig: sent[0].sig })).not.toBeNull()
  })

  it('sends an empty list with no line held, and with no source at all', async () => {
    const held = publisher({ nodes: () => [] })
    await held.publisher.publish('boot')
    expect(held.sent[0].nodes).toEqual([])
    const none = publisher()
    await none.publisher.publish('boot')
    expect(none.sent[0].nodes).toEqual([])
  })

  it('publishes again when a node line comes up, and again when it drops', async () => {
    let nodes: ReachNode[] = []
    let changed = 0
    const { sent, publisher: p } = publisher({ nodes: () => nodes, onChanged: () => void (changed += 1) })
    await p.publish('boot')
    nodes = [HKG]
    expect(await p.publish('relay node line')).toBe('published')
    expect(sent[1].nodes).toEqual([HKG])
    nodes = []
    expect(await p.publish('relay node line')).toBe('published')
    expect(sent[2].nodes).toEqual([])
    expect(await p.publish('relay node line')).toBe('unchanged')
    // Every accepted card that differs is news for the phone.
    expect(changed).toBe(3)
  })

  it('publishes a card whose only way in is a node line', async () => {
    const { sent, publisher: p } = publisher({ endpoints: () => [], relay: () => false, nodes: () => [HKG] })
    expect(await p.publish('boot')).toBe('published')
    expect(sent[0].reach).toMatchObject({ lan: [], tailnet: null, relay: false })
    expect(sent[0].nodes).toEqual([HKG])
  })

  it(`sends no more than the registry reads (${REACH_NODES_MAX})`, async () => {
    const many = Array.from({ length: REACH_NODES_MAX + 2 }, (_, i) => ({ id: `n-${i}`, origin: `https://n${i}.example` }))
    const { sent, publisher: p } = publisher({ nodes: () => many })
    await p.publish('boot')
    expect(sent[0].nodes).toHaveLength(REACH_NODES_MAX)
  })
})

describe('registerDesktop files the node lines beside the card', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  const claimed = async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'cookrew-reach-nodes-'))
    dirs.push(base)
    const bodies: string[] = []
    let index = 0
    const replies = [{ status: 201, body: { username: 'mira', deviceId: 'ignored', session: { token: 'tok', exp: 2e12 } } }, { status: 204 }]
    const fetch = (_url: string, init?: RequestInit): Promise<Response> => {
      bodies.push(String(init?.body ?? ''))
      const reply = replies[Math.min(index, replies.length - 1)]
      index += 1
      return Promise.resolve(new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status }))
    }
    const accounts = new Accounts({ base, origin: 'https://registry.test', fetch, deviceName: 'Test Mac' })
    await accounts.claim({ username: 'mira', password: 'correct-horse-battery' })
    return { accounts, bodies }
  }

  it('puts `nodes` at the top of the body, never inside `reach`', async () => {
    const { accounts, bodies } = await claimed()
    const reach = { reach: { lan: [], tailnet: null, relay: true, at: new Date(AT).toISOString(), deviceId: 'd' }, sig: 'sig', nodes: [HKG] }
    await accounts.registerDesktop([], reach)
    const body = JSON.parse(bodies[1]) as Record<string, unknown>
    expect(body.nodes).toEqual([HKG])
    expect(body.reach).not.toHaveProperty('nodes')
    expect(body.sig).toBe('sig')
  })

  it('says nothing of nodes with no card: what the registry holds is kept', async () => {
    const { accounts, bodies } = await claimed()
    await accounts.registerDesktop([])
    expect(JSON.parse(bodies[1])).not.toHaveProperty('nodes')
  })
})
