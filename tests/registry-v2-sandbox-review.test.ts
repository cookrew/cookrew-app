import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { createECDH, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, type V2Identity } from '../registry/src/v2-routes'
import { V2Accounts } from '../registry/src/v2-accounts'
import { createRelayHttp } from '../registry/src/relay-http'
import { writeHeldPasskey } from '../registry/src/auth-passkey'
import type { Signed } from '../registry/src/v2-http'
import type { AuthRequest } from '../registry/src/auth-requests'
import { dialRelay } from '../src/main/relay-dial'
import { bootAuthSite, Client, desktopDevice, pkce, bearer as authBearer, passwordAccount, type Answer, type AuthSite } from './support/auth-site-harness'

/**
 * THE SECURITY REVIEW OF THE SANDBOX LANE, one finding per block. Each test
 * here failed before its fix: the door claim takes its device from the
 * session (H1), a sandbox adds no way into the account (H2), pushes nothing
 * and unsubscribes only itself (M1), and the guest list holds its edges (L2,
 * L3, L5), with the owner's own team closed to a sandbox's call token.
 */

const PASSWORD = 'correct horse battery staple'

const device = (kind: 'desktop' | 'phone' = 'desktop', name = 'Mac mini') => ({
  id: randomUUID(),
  kind,
  name,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') }
})

/* ── H1: a door claim names the device the session is on ───────────────────── */

describe('H1 · the relay ticket takes its machine from the session', () => {
  const NAME = '@drej/cookrew-alpha'
  const sessions = new Map<string, { username: string; deviceId: string; sandbox: boolean }>()
  const directory = new Map<string, string>()
  const shut: (() => Promise<void> | void)[] = []
  afterEach(async () => {
    for (const close of shut.splice(0)) await close()
    sessions.clear()
    directory.clear()
  })

  async function standUp(): Promise<{ origin: string; hub: { holderOf(name: string): string | null; has(name: string): boolean } }> {
    const relay = createRelayHttp({
      identity: { challenge: () => 'ch', assert: () => ({ ok: false, reason: 'unknown' }) } as unknown as IdentityService,
      sessionOf: (request) => sessions.get(String(request.headers.authorization ?? '').replace(/^Bearer /, '')) ?? null,
      doorHeldElsewhere: (handle, team, deviceId) => {
        const holder = directory.get(`${handle}/${team}`)
        return holder !== undefined && holder !== deviceId
      }
    })
    const server: Server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://relay.local')
      if (relay.handle(request, response, url.pathname.split('/').filter(Boolean), url)) return
      response.writeHead(404).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    shut.push(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        })
    )
    return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hub: relay.hub }
  }

  const ticket = async (origin: string, token: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await fetch(`${origin}/v1/relay/ticket`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: NAME, ...body })
    })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
  }

  const hold = async (origin: string, token: string, deviceId: string, as: string): Promise<void> => {
    const got = await ticket(origin, token, { as, deviceId })
    expect(got.status).toBe(200)
    const line = dialRelay({ origin, ticket: String(got.body.ticket) })
    await line.ready
    shut.push(() => line.close())
  }

  it('refuses a body that names another device than the session’s', async () => {
    const relay = await standUp()
    sessions.set('mac-a', { username: 'drej', deviceId: 'aaaa-1', sandbox: false })
    const lied = await ticket(relay.origin, 'mac-a', { as: 'Mac A', deviceId: 'bbbb-2' })
    expect(lied.status).toBe(403)
    expect(lied.body.error).toBe('not_this_device')
    // Naming itself, or nothing at all, still works.
    expect((await ticket(relay.origin, 'mac-a', { as: 'Mac A', deviceId: 'AAAA-1' })).status).toBe(200)
    expect((await ticket(relay.origin, 'mac-a', {})).status).toBe(200)
  })

  it('a sandbox cannot take a door another machine holds, at the ticket or at the line', async () => {
    const relay = await standUp()
    sessions.set('mac-a', { username: 'drej', deviceId: 'aaaa-1', sandbox: false })
    sessions.set('vm', { username: 'drej', deviceId: 'cccc-3', sandbox: true })
    // A ticket minted while the name was free…
    const early = await ticket(relay.origin, 'vm', { as: 'Sandbox', deviceId: 'cccc-3' })
    expect(early.status).toBe(200)
    await hold(relay.origin, 'mac-a', 'aaaa-1', 'Mac A')
    // …opens no line once the Mac holds it.
    const down = await fetch(`${relay.origin}/v1/relay/door?ticket=${String(early.body.ticket)}`)
    expect(down.status).toBe(403)
    expect(((await down.json()) as { error: string }).error).toBe('sandbox_device')
    expect(relay.hub.holderOf(NAME)).toBe('aaaa-1')
    const late = await ticket(relay.origin, 'vm', { as: 'Sandbox', deviceId: 'cccc-3' })
    expect(late.status).toBe(403)
    expect(late.body.error).toBe('sandbox_device')
  })

  it('nor one the directory says another machine holds while it is offline; a free name is its own', async () => {
    const relay = await standUp()
    sessions.set('vm', { username: 'drej', deviceId: 'cccc-3', sandbox: true })
    directory.set('drej/cookrew-alpha', 'aaaa-1')
    expect((await ticket(relay.origin, 'vm', { as: 'Sandbox', deviceId: 'cccc-3' })).status).toBe(403)
    directory.clear()
    await hold(relay.origin, 'vm', 'cccc-3', 'Sandbox')
    expect(relay.hub.holderOf(NAME)).toBe('cccc-3')
  })
})

/* ── a sandbox's session allows no app as its owner ──────────────────────────── */

describe('a sandbox’s own session signs in to no app of the site', () => {
  let site: AuthSite
  beforeAll(async () => {
    site = await bootAuthSite({ split: true })
  })
  afterAll(async () => {
    await site.close()
  })
  const challenge = 'c'.repeat(43)
  const state = 's'.repeat(24)
  /** The app's consent page for whoever holds this session's cookie on the auth host, and the answer to allowing it. */
  async function consentAs(token: string, app: string): Promise<{ page: string; allowed: Answer }> {
    const client = new Client(site, 'browser')
    const cookie = { cookie: `__Host-cr_session=${token}` }
    const opened = await client.call(site.A, 'GET', `/apps/authorize?app=${app}&code_challenge=${challenge}&state=${state}`, undefined, cookie)
    expect(opened.status, opened.text).toBe(303)
    const ticket = String(opened.headers.location)
    const page = (await client.call(site.A, 'GET', ticket, undefined, cookie)).text
    const allowed = await client.call(site.A, 'POST', ticket, undefined, { ...cookie, origin: site.A, 'content-type': 'application/x-www-form-urlencoded' })
    return { page, allowed }
  }

  it('shows it the way in, as to somebody signed out, and gives it no code for coboard or the game table', async () => {
    const app = new Client(site, 'app')
    // On a split registry the account is made on the API host.
    const made = await app.call(site.API, 'POST', '/v2/accounts', { username: `appown${randomBytes(3).toString('hex')}`, password: PASSWORD, device: desktopDevice('First Mac').payload })
    expect(made.status, made.text).toBe(201)
    const owner = { token: String((made.body.session as { token: string }).token) }
    const minted = await app.call(site.API, 'POST', '/v2/me/join-codes', { purpose: 'sandbox' }, authBearer(owner.token))
    expect(minted.status, minted.text).toBe(201)
    const joined = await app.call(site.API, 'POST', '/v2/join', { code: minted.body.code, device: desktopDevice('Sandbox').payload })
    expect(joined.status, joined.text).toBe(201)
    // The owner's own session is asked what the app may do.
    expect((await consentAs(owner.token, 'note')).page).toContain('wants to work with your computers')
    for (const one of ['note', 'table']) {
      const asSandbox = await consentAs(String(joined.body.token), one)
      expect(asSandbox.page, one).not.toContain('wants to work with your computers')
      expect(asSandbox.allowed.text, one).not.toContain('code=')
    }
  })
})

/* ── H2: a sandbox adds no way in ────────────────────────────────────────────── */

describe('H2 · a sandbox links no provider and adds no passkey', () => {
  let site: AuthSite
  beforeAll(async () => {
    site = await bootAuthSite()
  })
  afterAll(async () => {
    await site.close()
  })

  async function sandboxOnSite(): Promise<{ token: string; payload: ReturnType<typeof desktopDevice>['payload'] }> {
    const owner = await passwordAccount(site, `h2own${randomBytes(3).toString('hex')}`)
    const app = new Client(site, 'app')
    const minted = await app.call(site.P, 'POST', '/v2/me/join-codes', { purpose: 'sandbox' }, authBearer(owner.token))
    expect(minted.status, minted.text).toBe(201)
    const vm = desktopDevice('Sandbox')
    const joined = await app.call(site.P, 'POST', '/v2/join', { code: minted.body.code, device: vm.payload })
    expect(joined.status, joined.text).toBe(201)
    return { token: String(joined.body.token), payload: vm.payload }
  }

  it('refuses a link request and a passkey request on the auth host', async () => {
    const vm = await sandboxOnSite()
    const app = new Client(site, 'vm')
    for (const intent of [{ intent: 'link', provider: 'github', current: PASSWORD }, { intent: 'passkey' }]) {
      const opened = await app.call(site.P, 'POST', '/v2/auth/requests', {
        client: 'desktop',
        device: vm.payload,
        ...pkce(),
        back: { scheme: true, port: 53111 },
        ...intent
      }, authBearer(vm.token))
      expect(opened.status, intent.intent).toBe(403)
      expect(opened.body.error, intent.intent).toBe('sandbox_device')
    }
  })

  it('refuses the app’s own provider link before its step-up', async () => {
    const vm = await sandboxOnSite()
    const { challenge, state } = pkce()
    const started = await new Client(site, 'vm').call(site.P, 'POST', '/v2/oauth/github/start', {
      intent: 'link',
      state,
      challenge,
      back: { scheme: true, port: 53111 },
      current: PASSWORD
    }, authBearer(vm.token))
    expect(started.status, started.text).toBe(403)
    expect(started.body.error).toBe('sandbox_device')
  })

  it('writes no held passkey for a sandbox, even from the session that opened it', () => {
    const signed = {
      claims: { jti: 'j1', dev: 'd1', sub: 'drej' },
      account: { username: 'drej' },
      device: { id: 'd1', kind: 'desktop', sandbox: { by: 'host', at: 1 } }
    } as unknown as Signed
    const request = { client: 'desktop', opener: { username: 'drej', jti: 'j1', device: 'd1' }, enrolment: { name: 'Key' } } as unknown as AuthRequest
    const written = writeHeldPasskey({ v2: site.v2 }, request, signed)
    expect(written).toMatchObject({ ok: false, status: 403, body: { error: 'sandbox_device' } })
  })
})

/* ── M1, L1, L2, L3, L5, call-token: on one registry ────────────────────────── */

function vapidPair(): { publicKey: string; privateKey: string } {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string }
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
  return { publicKey: point.toString('base64url'), privateKey: jwk.d }
}
const browserKeys = (): { p256dh: string; auth: string } => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') }
}

let origin = ''
let dir = ''
let v2: V2Identity
let doors: DoorStore
let server: Server

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'v2-sandbox-review-'))
  doors = new DoorStore(dir, { allowPrivate: true })
  v2 = createV2(dir, {
    secondStep: 'legacy',
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000, joinPerMinute: 1000, joinCodesPerHour: 1000 },
    push: { ...vapidPair(), subject: 'mailto:ops@cookrew.dev', fetch: async () => new Response(null, { status: 201 }) }
  })
  server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors,
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
  rmSync(dir, { recursive: true, force: true })
})

const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${origin}${p}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
const bodyOf = async <T>(res: Response): Promise<T> => (await res.json()) as T

interface Who {
  username: string
  token: string
  deviceId: string
}
let made = 0
async function host(prefix = 'rv'): Promise<Who> {
  const username = `${prefix}${++made}`
  const desk = device()
  const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: desk })
  expect(res.status).toBe(201)
  return { username, token: (await bodyOf<{ session: { token: string } }>(res)).session.token, deviceId: desk.id }
}
async function sandboxOf(owner: Who, joining = device('desktop', 'Sandbox')): Promise<Who> {
  const minted = await call('POST', '/v2/me/join-codes', { purpose: 'sandbox' }, bearer(owner.token))
  const res = await call('POST', '/v2/join', { code: (await bodyOf<{ code: string }>(minted)).code, device: joining })
  expect(res.status).toBe(201)
  return { username: owner.username, token: (await bodyOf<{ token: string }>(res)).token, deviceId: joining.id }
}
const putGuests = (owner: Who, vm: Who, usernames: string[]): Promise<Response> =>
  call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames }, bearer(owner.token))

describe('M1 · a sandbox pushes nothing, and unsubscribes only itself', () => {
  it('refuses send, even to a live subscription of the account', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const sub = await call('POST', '/v2/me/push/subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc:APA91b', keys: browserKeys() }, bearer(owner.token))
    expect(sub.status).toBe(201)
    const { id } = await bodyOf<{ id: string }>(sub)
    expect((await call('PUT', `/v2/me/desktops/${vm.deviceId}`, { name: 'Sandbox', workspaces: [] }, bearer(vm.token))).status).toBe(204)
    const sent = await call('POST', '/v2/me/push/send', { subscription: id, body: randomBytes(64).toString('base64url'), ttl: 60, urgency: 'high' }, bearer(vm.token))
    expect(sent.status).toBe(403)
    expect((await bodyOf<{ error: string }>(sent)).error).toBe('sandbox_device')
  })

  it('may remove its own subscription and no other device’s', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const theirs = await bodyOf<{ id: string }>(await call('POST', '/v2/me/push/subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/own:APA91b', keys: browserKeys() }, bearer(owner.token)))
    const mine = await bodyOf<{ id: string }>(await call('POST', '/v2/me/push/subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/vm:APA91b', keys: browserKeys() }, bearer(vm.token)))
    expect((await call('DELETE', `/v2/me/push/subscriptions/${theirs.id}`, undefined, bearer(vm.token))).status).toBe(404)
    expect(v2.pushSubscriptions.list(owner.username).some((row) => row.id === theirs.id)).toBe(true)
    expect((await call('DELETE', `/v2/me/push/subscriptions/${mine.id}`, undefined, bearer(vm.token))).status).toBe(204)
  })
})

describe('L1 · a sandbox reaches no other machine of its account through the relay', () => {
  it('answers 404 for the owner’s Mac', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const res = await fetch(`${origin}/api/m/${owner.deviceId}/api/echo`, { headers: { 'x-cookrew-session': vm.token } })
    expect(res.status).toBe(404)
  })

  // The one road out: its own host's SEALED session, for the host's Magpie (v2-canvas-relay.ts · hostOf).
  it('reaches the host that vouched for it by the sealed session only', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const sealed = await fetch(`${origin}/api/m/${owner.deviceId}/~seal/hello`, { method: 'POST', headers: { 'x-cookrew-session': vm.token } })
    // Admitted: what answers is the line (no machine holds one in this test), never the not-found of a stranger.
    expect(sealed.status).not.toBe(404)
    const plain = await fetch(`${origin}/api/m/${owner.deviceId}/api/fleet`, { headers: { 'x-cookrew-session': vm.token } })
    expect(plain.status).toBe(404)
  })

  it('reaches no other sandbox, sealed or not', async () => {
    const owner = await host()
    const one = await sandboxOf(owner)
    const two = await sandboxOf(owner)
    for (const route of ['~seal/hello', 'api/echo']) {
      const res = await fetch(`${origin}/api/m/${two.deviceId}/${route}`, { method: 'POST', headers: { 'x-cookrew-session': one.token } })
      expect(res.status, route).toBe(404)
    }
  })
})

describe('the guest list holds its edges', () => {
  it('L2 · a sandbox joining again with a sandbox code keeps its guests', async () => {
    const owner = await host()
    const vm = device('desktop', 'Sandbox')
    const box = await sandboxOf(owner, vm)
    const ana = await host('rvana')
    expect((await putGuests(owner, box, [ana.username])).status).toBe(200)
    await sandboxOf(owner, vm)
    expect(v2.accounts.get(owner.username)?.devices.find((d) => d.id === vm.id)?.sandbox?.guests).toEqual([ana.username])
  })

  it('L3 · one username is a guest of at most eight rooms', async () => {
    const owner = await host()
    const ana = await host('rvana')
    const rooms: Who[] = []
    for (let i = 0; i < 9; i += 1) rooms.push(await sandboxOf(owner))
    for (const room of rooms.slice(0, 8)) expect((await putGuests(owner, room, [ana.username])).status).toBe(200)
    // Writing an existing room again is no new room.
    expect((await putGuests(owner, rooms[0], [ana.username])).status).toBe(200)
    const ninth = await putGuests(owner, rooms[8], [ana.username])
    expect(ninth.status).toBe(400)
    expect(await bodyOf(ninth)).toMatchObject({ error: 'guest_full', usernames: [ana.username] })
  })

  it('L5 · a deleted account’s name is dropped from a list quietly; a name never held is still unknown_user', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const ana = await host('rvana')
    const bo = await host('rvbo')
    expect((await putGuests(owner, vm, [ana.username, bo.username])).status).toBe(200)
    expect(v2.accounts.close(ana.username)).toBe(true)
    // On load: the reread store lists only who still exists.
    const reread = new V2Accounts(dir)
    expect(reread.get(owner.username)?.devices.find((d) => d.id === vm.deviceId)?.sandbox?.guests).toEqual([bo.username])
    // At PUT: the stale name in the owner's list goes, without a refusal.
    const res = await putGuests(owner, vm, [ana.username, bo.username])
    expect(res.status).toBe(200)
    expect(await bodyOf(res)).toEqual({ deviceId: vm.deviceId, guests: [bo.username] })
    const never = await putGuests(owner, vm, ['never-was-anyone'])
    expect(never.status).toBe(400)
    expect(await bodyOf(never)).toMatchObject({ error: 'unknown_user', usernames: ['never-was-anyone'] })
  })
})

describe('a sandbox at the owner’s own team', () => {
  it('gets no call token there', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    const registered = doors.register(owner.username, {
      handle: owner.username,
      name: 'alpha',
      title: 'Alpha',
      door: 'Pilot',
      agents: 1,
      transport: 'relay',
      sealKey: 'MCowBQYDK2VuAyEApz6yO0AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ab',
      address: `https://cookrew.dev/@${owner.username}/alpha`,
      access: 'account',
      rails: []
    } as never)
    expect(registered.ok).toBe(true)
    expect((await call('POST', `/v2/teams/@${owner.username}/alpha/call-token`, {}, bearer(owner.token))).status).toBe(201)
    const res = await call('POST', `/v2/teams/@${owner.username}/alpha/call-token`, {}, bearer(vm.token))
    expect(res.status).toBe(403)
    expect((await bodyOf<{ error: string }>(res)).error).toBe('sandbox_device')
  })
})
