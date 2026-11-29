import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { consoleMayAsk } from '../registry/src/console-scope'
import { RELAY_NODES_PATH } from '../registry/src/v2-relay-nodes-route'
import { relayPassWorld, type RelayPassWorld } from './registry-relay-pass-world'

/**
 * GET /v2/me/relay-nodes — WHICH STANDALONE RELAYS A SIGNED-IN DEVICE MAY ASK A
 * PASS FOR, AND WHERE EACH ANSWERS.
 *
 * Only the operator's allow-list (COOKREW_RELAY_NODES), only the entries it
 * named an origin for, sorted by id. Nothing of the request reaches the answer.
 */

const PER_MINUTE = 4
const HKG = 'https://relay-hkg.cookrew.dev'
const TYO = 'https://relay-tyo.cookrew.dev'
let world: RelayPassWorld
let off: RelayPassWorld
let n = 0
const name = (): string => `nodes${++n}`

beforeAll(async () => {
  // Listed out of order, and one without an origin: the answer sorts, and omits it.
  world = await relayPassWorld({ relay: { nodes: [`tyo-1=${TYO}`, 'fra-1', `hkg-1=${HKG}`], passesPerMinute: PER_MINUTE } })
  off = await relayPassWorld()
})
afterAll(async () => {
  await world.close()
  await off.close()
})

const list = async (
  at: RelayPassWorld,
  token: string | null,
  init: RequestInit = {}
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> => {
  const response = await fetch(`${at.origin}${RELAY_NODES_PATH}`, {
    ...init,
    headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(init.headers as Record<string, string> | undefined) }
  })
  const text = await response.text()
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, headers: response.headers }
}

describe('GET /v2/me/relay-nodes', () => {
  it('answers the configured nodes that have an origin, sorted by id, and nothing else', async () => {
    const desk = await world.account(name())
    const out = await list(world, desk.token)
    expect(out.status).toBe(200)
    expect(out.body).toEqual({ nodes: [{ id: 'hkg-1', origin: HKG }, { id: 'tyo-1', origin: TYO }] })
    expect(out.headers.get('cache-control')).toBe('private, no-store')
  })

  it('is the same list for a phone and for a console page (its allow-list names the route)', async () => {
    const desk = await world.account(name())
    const phone = world.device(desk.username, 'phone')
    const page = world.device(desk.username, 'browser', { console: true })
    expect((await list(world, phone.token)).body).toEqual({ nodes: [{ id: 'hkg-1', origin: HKG }, { id: 'tyo-1', origin: TYO }] })
    expect((await list(world, page.token)).status).toBe(200)
    expect(consoleMayAsk('GET', RELAY_NODES_PATH)).toBe(true)
    expect(consoleMayAsk('POST', RELAY_NODES_PATH)).toBe(false)
  })

  it('refuses a caller with no session, a forged token and a pending phone', async () => {
    const desk = await world.account(name())
    const pending = world.device(desk.username, 'phone', { pendingBy: desk.deviceId })
    expect((await list(world, null)).status).toBe(401)
    expect((await list(world, `${desk.token}x`)).status).toBe(401)
    expect((await list(world, pending.token)).status).toBe(401)
  })

  it('takes the session as a Bearer only: a cookie buys nothing', async () => {
    const desk = await world.account(name())
    const out = await list(world, null, { headers: { cookie: `__Host-cr_session=${desk.token}; cr_session=${desk.token}` } })
    expect(out.status).toBe(401)
  })

  it('is a 404 for any other method', async () => {
    const desk = await world.account(name())
    expect((await list(world, desk.token, { method: 'POST' })).status).toBe(404)
    expect((await list(world, desk.token, { method: 'DELETE' })).status).toBe(404)
  })

  it('is a 404 when the registry offers no relay passes at all', async () => {
    const desk = await off.account(name())
    const out = await list(off, desk.token)
    expect(out.status).toBe(404)
    expect(out.body.error).toBe('not_found')
  })

  it('is limited per device like the pass route, without spending the pass budget', async () => {
    const desk = await world.account(name())
    for (let i = 0; i < PER_MINUTE; i += 1) expect((await list(world, desk.token)).status).toBe(200)
    const limited = await list(world, desk.token)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
    // The pass a line needs is still there to be had.
    expect((await world.post(desk.token, { node: 'hkg-1', role: 'line' })).status).toBe(201)
  })
})

// The console's outside view of /v2/me/desktops omits each machine's body, but
// the node lines a Mac holds are the operator's addresses, not the machine's
// contents: the console needs them to send a phone's sealed traffic through
// the node (2026-11-29), so they ride on every row for every session kind.
describe('GET /v2/me/desktops carries each Mac\'s node lines, the console included', () => {
  const rows = async (token: string): Promise<Array<Record<string, unknown>>> => {
    const response = await fetch(`${world.origin}/v2/me/desktops`, { headers: { authorization: `Bearer ${token}` } })
    expect(response.status).toBe(200)
    return (await response.json()) as Array<Record<string, unknown>>
  }

  it('a console page sees nodes and no body; a forged node is never shown', async () => {
    const desk = await world.account(name())
    const filed = world.v2.accounts.putDesktop(desk.username, desk.deviceId, {
      name: 'Mac',
      workspaces: [],
      nodes: [{ id: 'hkg-1', origin: HKG }]
    })
    expect(filed.ok).toBe(true)
    const page = world.device(desk.username, 'browser', { console: true })
    const [row] = await rows(page.token)
    expect(row.nodes).toEqual([{ id: 'hkg-1', origin: HKG }])
    expect(row).not.toHaveProperty('reach')
    expect(row).not.toHaveProperty('workspaces')
    const [own] = await rows(desk.token)
    expect(own.nodes).toEqual([{ id: 'hkg-1', origin: HKG }])

    world.v2.accounts.putDesktop(desk.username, desk.deviceId, { name: 'Mac', workspaces: [], nodes: [{ id: 'hkg-1', origin: 'https://evil.example' }] })
    expect((await rows(page.token))[0].nodes).toEqual([])
  })
})

