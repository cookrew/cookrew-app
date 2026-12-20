import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { OpsPage, OpsSummary } from '../registry/src/ops-view'
import { OPS_AUDIT_FILE, openOpsAudit } from '../registry/src/ops-audit'
import type { FetchLike } from '../registry/src/ops-gateway'
import { opsUserKey } from '../src/shared/ops'
import { retiredDigest } from '../registry/src/v2-accounts'
import { DEVICE_NAME, JWK, PASSWORD, makeOpsWorld, type OpsWorld } from './support/registry-ops-world'

const PROVIDER_DEVICE = '083132a8-5727-843e-b353-bd2d00f018c6'
// Each world boots twice and hashes passwords: slow beside other files.
vi.setConfig({ testTimeout: 30_000 })

let world: OpsWorld | null = null
afterEach(async () => {
  await world?.close()
  world = null
})

const get = (route: string, token?: string): Promise<Response> =>
  fetch(`${world?.origin}${route}`, token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } })

describe('GET /v2/ops/* (registry, operator only)', () => {
  it('answers the ordinary 404 to a stranger, a signed-in non-owner and a write', async () => {
    world = await makeOpsWorld({ owner: 'drej' }, ['drej'])
    const ordinary = await (await get('/v2/nothing-here')).json()
    const mallory = await world.signUp('mallory')
    for (const route of ['/v2/ops/users', '/v2/ops/summary']) {
      const anonymous = await get(route)
      expect(anonymous.status).toBe(404)
      expect(await anonymous.json()).toEqual(ordinary)
      const other = await get(route, mallory)
      expect(other.status).toBe(404)
      expect(await other.json()).toEqual(ordinary)
    }
    const write = await fetch(`${world.origin}/v2/ops/users`, { method: 'POST', headers: { authorization: `Bearer ${world.tokens.drej}` } })
    expect(write.status).toBe(404)
  })

  it('lists users with devices, a live sandbox and rooms, and nothing secret', async () => {
    world = await makeOpsWorld({ owner: 'drej' }, ['drej'])
    const { v2 } = world
    const owner = world.tokens.drej
    await world.signUp('alice')
    await world.signUp('bob')
    v2.cloud.orders.putOffer({ account: 'cookrew-cloud', deviceId: PROVIDER_DEVICE, sandboxes: { capacity: 4, lifetimeMs: 86_400_000 }, models: null })
    const placed = v2.cloud.orders.create({ user: 'alice', provider: { account: 'cookrew-cloud', deviceId: PROVIDER_DEVICE }, name: null, firstTask: 'a private first task' })
    expect(placed.ok).toBe(true)
    const sandboxDevice = randomUUID()
    v2.rooms.store.open({ deviceId: sandboxDevice, account: 'alice', guests: ['bob'], endsAt: Date.now() + 86_400_000 })

    const page = (await (await get('/v2/ops/users?limit=2', owner)).json()) as OpsPage
    expect(page.total).toBe(3)
    expect(page.users).toHaveLength(2)
    const all = (await (await get('/v2/ops/users', owner)).json()) as OpsPage
    const alice = all.users.find((u) => u.username === 'alice')
    expect(alice).toMatchObject({ devices: 1, sandbox: { state: 'queued', provider: 'cookrew-cloud' }, roomsOwned: 1, roomsMember: 0 })
    expect(alice?.lastSeenAt).toBeTypeOf('number')
    expect(all.users.find((u) => u.username === 'bob')).toMatchObject({ sandbox: null, roomsOwned: 0, roomsMember: 1 })

    const summary = (await (await get('/v2/ops/summary', owner)).json()) as OpsSummary
    expect(summary).toMatchObject({ registered: 3, seen: { d1: 3, d7: 3, d30: 3 }, sandboxes: { live: 1, providers: [{ provider: 'cookrew-cloud', live: 1, capacity: 4 }] } })

    const text = JSON.stringify([all, summary])
    for (const secret of [PASSWORD, JWK.x, DEVICE_NAME, 'a private first task', PROVIDER_DEVICE, sandboxDevice, owner, '"jwk"', '"email"', '"password"', '"token"', '"recovery"']) {
      expect(text).not.toContain(secret)
    }

    // Every operator read is one audit line, holding no part of the answer; refused reads write none.
    const lines = readFileSync(path.join(world.dir, OPS_AUDIT_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(lines.map((l) => [l.by, l.route, l.page])).toEqual([
      ['drej', '/v2/ops/users', 1],
      ['drej', '/v2/ops/users', 1],
      ['drej', '/v2/ops/summary', undefined]
    ])
    expect(readFileSync(path.join(world.dir, OPS_AUDIT_FILE), 'utf8')).not.toContain('alice')
    expect(openOpsAudit(world.dir).recent(2).map((e) => e.route)).toEqual(['/v2/ops/summary', '/v2/ops/users'])
  })

  it('does not exist when no owner is named', async () => {
    world = await makeOpsWorld({ owner: '' }, ['drej'])
    expect((await get('/v2/ops/summary', world.tokens.drej)).status).toBe(404)
  })

  it('does not mount for an owner nobody holds at boot, and nobody may claim the name (review M1)', async () => {
    world = await makeOpsWorld({ owner: 'opsboss' })
    const claim = await fetch(`${world.origin}/v2/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'opsboss', password: PASSWORD, device: { id: randomUUID(), kind: 'desktop', name: 'x', jwk: JWK } })
    })
    expect(claim.status).toBe(409)
    expect((await fetch(`${world.origin}/ops`)).status).toBe(404)
    expect((await get('/v2/ops/summary')).status).toBe(404)
  })
})

const SPEND = {
  today: { day: '2026-12-20', users: { alice: 7_000_000, ghost: 1 }, global: 7_000_001 },
  history: [{ day: '2026-12-19', users: { [opsUserKey('alice')]: 1_000_000, [opsUserKey('bob')]: 2_500_000 }, global: 3_500_000 }],
  userDailyCredit: 14_000_000,
  globalDailyCredit: 100_000_000,
  creditsPerCny: 1_000_000,
  historySince: '2026-12-19'
}

describe('the ops routes cannot be told apart from no route (review L1)', () => {
  it('answers each other caller exactly as at an unknown path, on /v2/ops/* and /ops', async () => {
    world = await makeOpsWorld({ owner: 'drej' }, ['drej', 'mallory'])
    const w = world
    const consoleToken = w.v2.tokens.mintSession('drej', randomUUID(), undefined, undefined, 'console').token
    const answer = async (route: string, init: RequestInit): Promise<[number, string]> => {
      const r = await fetch(`${w.origin}${route}`, init)
      return [r.status, await r.text()]
    }
    const callers: RequestInit[] = [
      {},
      { headers: { authorization: `Bearer ${w.tokens.mallory}` } },
      { headers: { cookie: `__Host-cr_session=${w.tokens.mallory}` } },
      { headers: { authorization: `Bearer ${consoleToken}` } },
      { headers: { cookie: `__Host-cr_session=${consoleToken}` } },
      // A write from another site, with the owner's own cookie: the router's bad_origin, as for any /v2 path.
      { method: 'POST', headers: { origin: 'https://evil.example', cookie: `__Host-cr_session=${w.tokens.drej}`, 'content-type': 'application/json' }, body: '{}' }
    ]
    for (const init of callers) {
      expect(await answer('/v2/ops/users', init)).toEqual(await answer('/v2/zzz', init))
      expect(await answer('/v2/ops/summary', init)).toEqual(await answer('/v2/zzz', init))
      expect(await answer('/ops', init)).toEqual(await answer('/zzz-no-page', init))
    }
    expect((await answer('/v2/ops/users', callers[5]))[0]).toBe(403)
  })
})

it('keys history by the digest the registry already keeps for a deleted name (review L3)', () => {
  for (const name of ['alice', 'Drej', 'a-b-9']) expect(opsUserKey(name)).toBe(retiredDigest(name))
})

describe('GET /ops (the operator page)', () => {
  let asked: { url: string; auth: string; redirect: string }[] = []
  const fetcher: FetchLike = async (url, init) => {
    asked = [...asked, { url, auth: init.headers.authorization, redirect: init.redirect }]
    return { ok: true, json: async () => SPEND }
  }
  const cookie = (token: string) => ({ headers: { cookie: `__Host-cr_session=${token}` } })
  const open = async (): Promise<OpsWorld> => {
    asked = []
    world = await makeOpsWorld({ owner: 'drej', modelsOrigin: 'https://models.test', fetcher }, ['drej'])
    return world
  }

  it('shows the operator users joined with spend, sorts by link, and audits the view', async () => {
    const w = await open()
    await w.signUp('alice')
    await w.signUp('bob')
    const answer = await fetch(`${w.origin}/ops?sort=cost30&dir=desc`, cookie(w.tokens.drej))
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(answer.headers.get('cache-control')).toBe('private, no-store')
    const html = await answer.text()
    expect(html).not.toContain('<script')
    expect(html).toContain('50% · ¥7.00')
    expect(html).toContain('¥8.00')
    expect(html.indexOf('>alice<')).toBeLessThan(html.indexOf('>bob<'))
    expect(html).toContain('30-day figures hold 2 days so far')
    expect(html).not.toContain(DEVICE_NAME)
    // The gateway was asked server-side with an ops pass naming the operator; the pass is not in the page.
    expect(asked).toHaveLength(1)
    expect(asked[0].url).toBe('https://models.test/cookrew/ops/usage')
    expect(asked[0].redirect).toBe('error')
    const pass = asked[0].auth.replace('Bearer ', '')
    expect(JSON.parse(Buffer.from(pass.split('.')[0], 'base64url').toString('utf8'))).toMatchObject({ scope: 'ops', aud: 'cookrew-models-ops', sub: 'drej' })
    expect(html).not.toContain(pass.split('.')[1])
    expect(openOpsAudit(w.dir).recent(1)[0]).toMatchObject({ by: 'drej', route: '/ops' })
  })

  it('answers anyone else, and the operator with a bearer, as an unknown page', async () => {
    const w = await open()
    const ordinary = await (await fetch(`${w.origin}/zzz-no-page`)).json()
    const mallory = await w.signUp('mallory')
    for (const init of [{}, cookie(mallory), { headers: { authorization: `Bearer ${w.tokens.drej}` } }]) {
      const answer = await fetch(`${w.origin}/ops`, init)
      expect(answer.status).toBe(404)
      expect(await answer.json()).toEqual(ordinary)
    }
    expect(asked).toHaveLength(0)
  })
})
