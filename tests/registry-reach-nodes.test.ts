import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, desktopBody } from '../registry/src/v2-routes'
import { canonicalJson } from '../registry/src/v2-reach'
import { REACH_NODES_MAX, configuredNodes, readReachNodes } from '../registry/src/v2-reach-nodes'
import type { V2Desktop } from '../registry/src/v2-accounts'

/**
 * THE RELAY NODE LINES A DESKTOP HOLDS, BESIDE ITS REACH CARD.
 *
 * A Mac that holds a second line at a standalone relay says so with its card:
 * `nodes: [{ id, origin }]`. It rides BESIDE the signed card, as `trusted`
 * does, so the signature covers exactly what it covered before and an older
 * registry ignores the field rather than refusing the card. The registry is
 * the authority on where its relays answer, so it keeps only entries that are
 * one of its own configured nodes at its own configured origin: a forged
 * origin is dropped, never stored, never handed to a phone.
 */

const PASSWORD = 'correct horse battery staple'
const CERT = 'a'.repeat(64)
const HKG = 'https://relay-hkg.cookrew.dev'
const TYO = 'https://relay-tyo.cookrew.dev'
const ORIGINS = new Map([
  ['hkg-1', HKG],
  ['tyo-1', TYO]
])

describe('readReachNodes', () => {
  it('keeps a configured node at its configured origin, as just { id, origin }', () => {
    expect(readReachNodes([{ id: 'hkg-1', origin: HKG, extra: 'x' }], ORIGINS)).toEqual([{ id: 'hkg-1', origin: HKG }])
  })

  it.each([
    ['a forged origin for a configured id', { id: 'hkg-1', origin: 'https://evil.example' }],
    ['another node’s origin', { id: 'hkg-1', origin: TYO }],
    ['an id the registry does not list', { id: 'fra-1', origin: 'https://relay-fra.cookrew.dev' }],
    ['an id the relay would refuse', { id: 'HKG-1', origin: HKG }],
    ['plain http', { id: 'hkg-1', origin: 'http://relay-hkg.cookrew.dev' }],
    ['an origin with a path', { id: 'hkg-1', origin: `${HKG}/` }],
    ['an origin with credentials', { id: 'hkg-1', origin: 'https://u:p@relay-hkg.cookrew.dev' }],
    ['no origin', { id: 'hkg-1' }],
    ['not an object', 'hkg-1'],
    ['null', null]
  ])('drops %s', (_why, entry) => {
    expect(readReachNodes([entry, { id: 'tyo-1', origin: TYO }], ORIGINS)).toEqual([{ id: 'tyo-1', origin: TYO }])
  })

  it('keeps one entry per node', () => {
    expect(readReachNodes([{ id: 'hkg-1', origin: HKG }, { id: 'hkg-1', origin: HKG }], ORIGINS)).toEqual([{ id: 'hkg-1', origin: HKG }])
  })

  it(`takes nothing from a list longer than ${REACH_NODES_MAX}`, () => {
    const many = Array.from({ length: REACH_NODES_MAX + 1 }, () => ({ id: 'hkg-1', origin: HKG }))
    expect(readReachNodes(many, ORIGINS)).toEqual([])
  })

  it('is empty for anything but an array, and for a registry with no relay nodes', () => {
    expect(readReachNodes({ id: 'hkg-1', origin: HKG }, ORIGINS)).toEqual([])
    expect(readReachNodes('hkg-1', ORIGINS)).toEqual([])
    expect(readReachNodes([{ id: 'hkg-1', origin: HKG }], null)).toEqual([])
  })

  it('is undefined when the field is absent: what was filed is kept', () => {
    expect(readReachNodes(undefined, ORIGINS)).toBeUndefined()
  })
})

describe('configuredNodes (what a reader is shown)', () => {
  it('shows a stored node only while the registry still lists it at that origin', () => {
    const stored = [
      { id: 'hkg-1', origin: HKG },
      { id: 'tyo-1', origin: TYO }
    ]
    expect(configuredNodes(stored, new Map([['hkg-1', HKG]]))).toEqual([{ id: 'hkg-1', origin: HKG }])
    expect(configuredNodes(stored, new Map([['hkg-1', 'https://moved.cookrew.dev']]))).toEqual([])
    expect(configuredNodes(undefined, ORIGINS)).toEqual([])
    expect(configuredNodes(stored, null)).toEqual([])
  })

  it('is on the desktop body beside the card, never inside it', () => {
    const desktop: V2Desktop = { deviceId: 'd', name: 'Solis', workspaces: [], reach: null, nodes: [{ id: 'hkg-1', origin: HKG }], updatedAt: 1 }
    const body = desktopBody(desktop, false, ORIGINS)
    expect(body.nodes).toEqual([{ id: 'hkg-1', origin: HKG }])
    expect(desktopBody({ ...desktop, nodes: undefined }, false, ORIGINS).nodes).toEqual([])
    expect(desktopBody(desktop, false).nodes).toEqual([])
  })
})

// ── over HTTP ──────────────────────────────────────────────────────────────

interface Up {
  origin: string
  close: () => Promise<void>
}

async function up(): Promise<Up> {
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-reach-nodes-'))
  const v2 = createV2(dir, {
    secondStep: 'legacy',
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 },
    relay: { nodes: [`hkg-1=${HKG}`, `tyo-1=${TYO}`, 'fra-1'] }
  })
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          rmSync(dir, { recursive: true, force: true })
          resolve()
        })
      })
  }
}

let site: Up
beforeAll(async () => {
  site = await up()
})
afterAll(async () => site.close())

const api = (p: string, init: RequestInit = {}): Promise<Response> => fetch(`${site.origin}${p}`, init)
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' })

type Pair = ReturnType<typeof generateKeyPairSync>
interface Desk {
  token: string
  deviceId: string
  pair: Pair
}

async function claim(username: string): Promise<Desk> {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as Record<string, string>
  const deviceId = randomUUID()
  const res = await api('/v2/accounts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD, device: { id: deviceId, kind: 'desktop', name: 'Solis', jwk } })
  })
  const body = (await res.json()) as { session: { token: string } }
  return { token: body.session.token, deviceId, pair }
}

/** The card exactly as v2-reach.ts · cardOf names it: no `nodes` in what is signed. */
const card = () => ({ lan: [{ url: 'https://192.168.1.24:8643', certFp: CERT }], tailnet: null, relay: true, at: new Date().toISOString() })

const put = (who: Desk, extra: Record<string, unknown>, withReach = true): Promise<Response> => {
  const reach = card()
  const sig = sign(null, Buffer.from(canonicalJson({ deviceId: who.deviceId, ...reach }), 'utf8'), who.pair.privateKey).toString('base64url')
  return api(`/v2/me/desktops/${who.deviceId}`, {
    method: 'PUT',
    headers: bearer(who.token),
    body: JSON.stringify({ name: 'Solis', workspaces: [], ...(withReach ? { reach, sig } : {}), ...extra })
  })
}

const desktops = async (who: Desk): Promise<{ nodes: unknown; reach: Record<string, unknown> | null }[]> =>
  (await (await api('/v2/me/desktops', { headers: bearer(who.token) })).json()) as { nodes: unknown; reach: Record<string, unknown> | null }[]

describe('a desktop files the node lines it holds, beside its card', () => {
  it('stores a configured node, drops a forged origin, and leaves the signed card as it was', async () => {
    const who = await claim('nodesone')
    const res = await put(who, {
      nodes: [
        { id: 'hkg-1', origin: HKG },
        { id: 'tyo-1', origin: 'https://evil.example' }
      ]
    })
    expect(res.status).toBe(204)
    const [row] = await desktops(who)
    expect(row.nodes).toEqual([{ id: 'hkg-1', origin: HKG }])
    expect(row.reach?.relay).toBe(true)
    expect(row.reach).not.toHaveProperty('nodes')
    expect(JSON.stringify(row)).not.toContain('evil.example')
  })

  it('is on /v2/me too', async () => {
    const who = await claim('nodestwo')
    await put(who, { nodes: [{ id: 'tyo-1', origin: TYO }] })
    const me = (await (await api('/v2/me', { headers: bearer(who.token) })).json()) as { desktops: { nodes: unknown }[] }
    expect(me.desktops[0].nodes).toEqual([{ id: 'tyo-1', origin: TYO }])
  })

  // A card filed without node lines comes from a build that holds none (an older
  // one; 2026-11-29 Solis went back to 0.6.72 and still showed hkg-1): it clears
  // them. A PUT with no card at all (a workspace list, a door claim) says nothing
  // of them and must keep them: clearing there wiped a held line within seconds.
  it('a card without node lines clears them; a PUT with no card keeps them; an empty list clears', async () => {
    const who = await claim('nodesthree')
    await put(who, { nodes: [{ id: 'hkg-1', origin: HKG }] })
    expect((await put(who, {}, false)).status).toBe(204)
    expect((await desktops(who))[0].nodes).toEqual([{ id: 'hkg-1', origin: HKG }])
    expect((await put(who, {})).status).toBe(204)
    expect((await desktops(who))[0].nodes).toEqual([])
    await put(who, { nodes: [{ id: 'hkg-1', origin: HKG }] })
    expect((await put(who, { nodes: [] })).status).toBe(204)
    expect((await desktops(who))[0].nodes).toEqual([])
  })

  it('takes a card whose nodes are all forged, and stores none of them', async () => {
    const who = await claim('nodesfour')
    const res = await put(who, { nodes: [{ id: 'evil', origin: 'https://evil.example' }, 'junk'] })
    expect(res.status).toBe(204)
    expect((await desktops(who))[0].nodes).toEqual([])
  })

  it('answers an empty list for a desktop that never filed any', async () => {
    const who = await claim('nodesfive')
    await put(who, {})
    expect((await desktops(who))[0].nodes).toEqual([])
  })
})
