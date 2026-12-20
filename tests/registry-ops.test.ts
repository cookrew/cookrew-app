import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { createV2 } from '../registry/src/v2-routes'
import type { V2Identity } from '../registry/src/v2-http'
import type { OpsPage, OpsSummary } from '../registry/src/ops-view'
import { OPS_AUDIT_FILE, openOpsAudit } from '../registry/src/ops-audit'
import { readFileSync } from 'node:fs'

const PASSWORD = 'correct horse battery staple'
const JWK = { kty: 'OKP', crv: 'Ed25519', x: 'Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyYWE' }
const PROVIDER_DEVICE = '083132a8-5727-843e-b353-bd2d00f018c6'

describe('GET /v2/ops/* (registry, operator only)', () => {
  let dir = ''
  let server: Server | null = null
  let origin = ''
  let v2: V2Identity

  const boot = async (owner: string): Promise<void> => {
    dir = mkdtempSync(path.join(tmpdir(), 'ops-reg-'))
    v2 = createV2(dir, { secondStep: 'legacy', limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 } })
    server = createRegistry({ store: new RegistryStore(dir), log: new TransparencyLog(dir), v2, ops: { owner, audit: openOpsAudit(dir) } })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server?.closeAllConnections()
      server?.close(() => resolve())
    })
    rmSync(dir, { recursive: true, force: true })
  })

  const signIn = async (username: string): Promise<string> => {
    const response = await fetch(`${origin}/v2/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: PASSWORD, device: { id: randomUUID(), kind: 'desktop', name: 'Secret Mac Name', jwk: JWK } })
    })
    expect(response.status).toBe(201)
    return ((await response.json()) as { session: { token: string } }).session.token
  }
  const get = (route: string, token?: string): Promise<Response> =>
    fetch(`${origin}${route}`, token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } })

  describe('with an owner named', () => {
    beforeEach(() => boot('drej'))

    it('answers the ordinary 404 to a stranger, a signed-in non-owner and a write', async () => {
      const ordinary = await (await get('/v2/nothing-here')).json()
      const mallory = await signIn('mallory')
      for (const route of ['/v2/ops/users', '/v2/ops/summary']) {
        const anonymous = await get(route)
        expect(anonymous.status).toBe(404)
        expect(await anonymous.json()).toEqual(ordinary)
        const other = await get(route, mallory)
        expect(other.status).toBe(404)
        expect(await other.json()).toEqual(ordinary)
      }
      const owner = await signIn('drej')
      const write = await fetch(`${origin}/v2/ops/users`, { method: 'POST', headers: { authorization: `Bearer ${owner}` } })
      expect(write.status).toBe(404)
    })

    it('lists users with devices, a live sandbox and rooms, and nothing secret', async () => {
      const owner = await signIn('drej')
      await signIn('alice')
      await signIn('bob')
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
      for (const secret of [PASSWORD, JWK.x, 'Secret Mac Name', 'a private first task', PROVIDER_DEVICE, sandboxDevice, owner, '"jwk"', '"email"', '"password"', '"token"', '"recovery"']) {
        expect(text).not.toContain(secret)
      }

      // Every operator read is one audit line, holding no part of the answer; refused reads write none.
      const lines = readFileSync(path.join(dir, OPS_AUDIT_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
      expect(lines.map((l) => [l.by, l.route, l.page])).toEqual([
        ['drej', '/v2/ops/users', 1],
        ['drej', '/v2/ops/users', 1],
        ['drej', '/v2/ops/summary', undefined]
      ])
      expect(readFileSync(path.join(dir, OPS_AUDIT_FILE), 'utf8')).not.toContain('alice')
      expect(openOpsAudit(dir).recent(2).map((e) => e.route)).toEqual(['/v2/ops/summary', '/v2/ops/users'])
    })
  })

  it('does not exist when no owner is named', async () => {
    await boot('')
    const token = await signIn('drej')
    expect((await get('/v2/ops/summary', token)).status).toBe(404)
  })
})
