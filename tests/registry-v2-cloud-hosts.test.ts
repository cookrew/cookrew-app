import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { request as httpRequest, type Server } from 'node:http'
import { createServer as netServer, type AddressInfo } from 'node:net'
import { rmSync } from 'node:fs'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, type V2Identity } from '../registry/src/v2-routes'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { OFFICIAL_PROVIDER_ACCOUNT, type SandboxOrder } from '../src/shared/cloud'
import { PASSWORD, cloudData, cloudWorld, device, fullOffer, provedSession, type CloudWorld } from './registry-v2-cloud-world'

/**
 * A HOSTED SANDBOX'S SESSION OPENS NOTHING OF THE USER'S, ON ANY HOST, as a
 * bearer or as a cookie, on the API and on pages. Each host chooses its own
 * credential (the API host drops the cookie, the auth host drops the bearer),
 * and the VM's scope is judged on the credential the host then uses: a
 * stranger's or a junk bearer beside the VM's cookie must not slip it past.
 */

interface Answer {
  status: number
  text: string
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = netServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })

let port = 0
const raw = (origin: string, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        headers: {
          host: new URL(origin).host,
          ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(payload.byteLength) }),
          ...headers
        }
      },
      (res) => {
        let text = ''
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
      }
    )
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

const asBearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
const asCookie = (token: string): Record<string, string> => ({ cookie: `__Host-cr_session=${token}` })

const SECRETS = ['Secret Mac', 'Secret Phone', 'Private Work']

let v2: V2Identity
let server: Server
let dir = ''
let API = ''
let AUTH = ''
let CONSOLE = ''
let user = { username: '', token: '', deviceId: '' }
let vm = { token: '', deviceId: '' }
let providerToken = ''

beforeAll(async () => {
  port = await freePort()
  const P = `http://localhost:${port}`
  AUTH = `http://auth.localhost:${port}`
  API = `http://api.localhost:${port}`
  CONSOLE = `http://console.localhost:${port}`
  const data = await cloudData({ v2: { origin: P, authOrigin: AUTH, apiOrigin: API, consoleOrigin: CONSOLE } })
  dir = data.dir
  v2 = createV2(dir, data.v2Options)
  server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    origin: P,
    v2
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))

  const desk = device('desktop', 'Secret Mac')
  const claimed = await raw(API, 'POST', '/v2/accounts', { username: 'hostowner', password: PASSWORD, device: desk })
  expect(claimed.status).toBe(201)
  user = { username: 'hostowner', token: (JSON.parse(claimed.text) as { session: { token: string } }).session.token, deviceId: desk.id }
  expect((await raw(API, 'PUT', `/v2/me/desktops/${desk.id}`, { name: 'Secret Mac', workspaces: [{ id: 'w1', name: 'Private Work' }] }, asBearer(user.token))).status).toBe(204)
  const phoneCode = JSON.parse((await raw(API, 'POST', '/v2/me/join-codes', { current: PASSWORD }, asBearer(user.token))).text) as { code: string }
  expect((await raw(API, 'POST', '/v2/join', { code: phoneCode.code, device: device('phone', 'Secret Phone') })).status).toBe(201)

  const provider = provedSession(v2, OFFICIAL_PROVIDER_ACCOUNT, data.machines.official.id)
  providerToken = provider.token
  expect((await raw(API, 'PUT', '/v2/provider/offer', fullOffer(), asBearer(provider.token))).status).toBe(200)
  const order = JSON.parse((await raw(API, 'POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, asBearer(user.token))).text) as SandboxOrder
  expect((await raw(API, 'POST', `/v2/provider/orders/${order.id}/state`, { state: 'starting' }, asBearer(provider.token))).status).toBe(200)
  const code = JSON.parse((await raw(API, 'POST', `/v2/provider/orders/${order.id}/join-code`, {}, asBearer(provider.token))).text) as { code: string }
  const joining = device('desktop', 'Hosted VM')
  const joined = await raw(API, 'POST', '/v2/join', { code: code.code, device: joining })
  expect(joined.status).toBe(201)
  vm = { token: (JSON.parse(joined.text) as { token: string }).token, deviceId: joining.id }
})
afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
  rmSync(dir, { recursive: true, force: true })
  forgetGrantRests()
})

/** Every way the VM's session can be presented, alone or beside another credential. */
const presentations = (): [string, Record<string, string>][] => [
  ['bearer', asBearer(vm.token)],
  ['cookie', asCookie(vm.token)],
  ['cookie + a junk bearer', { ...asCookie(vm.token), authorization: 'Bearer !!' }],
  ['cookie + the provider’s bearer', { ...asCookie(vm.token), ...asBearer(providerToken) }],
  ['cookie + a non-bearer authorization', { ...asCookie(vm.token), authorization: 'Basic eDp5' }]
]

const leaksNothing = (answer: Answer, label: string): void => {
  for (const secret of [...SECRETS, user.deviceId]) expect(answer.text, `${label}: ${secret}`).not.toContain(secret)
}

describe('on every host, with every credential', () => {
  it('the auth host: the account page, the account API and a PATCH reveal and change nothing', async () => {
    for (const [label, headers] of presentations()) {
      const page = await raw(AUTH, 'GET', '/account', undefined, { accept: 'text/html', ...headers })
      leaksNothing(page, `auth page, ${label}`)
      const me = await raw(AUTH, 'GET', '/v2/me', undefined, { origin: AUTH, ...headers })
      leaksNothing(me, `auth /v2/me, ${label}`)
      const factors = await raw(AUTH, 'GET', '/v2/me/factors', undefined, { origin: AUTH, ...headers })
      expect(factors.status, `auth factors, ${label}`).not.toBe(200)
      const patch = await raw(AUTH, 'PATCH', '/v2/me', { displayName: 'Taken over' }, { origin: AUTH, ...headers })
      expect(patch.status, `auth PATCH, ${label}`).not.toBe(200)
    }
    expect(v2.accounts.get(user.username)?.displayName).not.toBe('Taken over')
  })

  it('the API host, and the console’s page calling it', async () => {
    const origins: Record<string, string>[] = [{}, { origin: CONSOLE }]
    for (const origin of origins) {
      for (const [label, headers] of presentations()) {
        const tag = `${'origin' in origin ? 'console' : 'api'}, ${label}`
        leaksNothing(await raw(API, 'GET', '/v2/me', undefined, { ...origin, ...headers }), `${tag} /v2/me`)
        leaksNothing(await raw(API, 'GET', '/v2/me/desktops', undefined, { ...origin, ...headers }), `${tag} desktops`)
        const factors = await raw(API, 'GET', '/v2/me/factors', undefined, { ...origin, ...headers })
        // The provider's own bearer reads its own account's factors: that is not the user's.
        if (label !== 'cookie + the provider’s bearer') expect(factors.status, `${tag} factors`).not.toBe(200)
        const patch = await raw(API, 'PATCH', '/v2/me', { displayName: 'Taken over' }, { ...origin, ...headers })
        if (label !== 'cookie + the provider’s bearer') expect(patch.status, `${tag} PATCH`).not.toBe(200)
      }
    }
    expect(v2.accounts.get(user.username)?.displayName).not.toBe('Taken over')
  })

  it('the API host still answers the VM its own trimmed /v2/me as a bearer', async () => {
    const me = await raw(API, 'GET', '/v2/me', undefined, asBearer(vm.token))
    expect(me.status).toBe(200)
    expect((JSON.parse(me.text) as { devices: { id: string }[] }).devices.map((d) => d.id)).toEqual([vm.deviceId])
  })
})

describe('the apex, on a registry that is one host', () => {
  let world: CloudWorld
  let owner = { username: '', token: '', deviceId: '' }
  let hosted = { token: '' }
  let theProvider = ''
  beforeAll(async () => {
    world = await cloudWorld()
    const provider = await world.provider()
    theProvider = provider.token
    expect((await world.offer(provider)).status).toBe(200)
    owner = await world.host()
    expect((await world.call('PUT', `/v2/me/desktops/${owner.deviceId}`, { name: 'Secret Mac', workspaces: [] }, { authorization: `Bearer ${owner.token}` })).status).toBe(204)
    const order = (await (await world.call('POST', '/v2/me/cloud-sandboxes', { provider: provider.deviceId }, { authorization: `Bearer ${owner.token}` })).json()) as SandboxOrder
    await world.call('POST', `/v2/provider/orders/${order.id}/state`, { state: 'starting' }, { authorization: `Bearer ${provider.token}` })
    const code = (await (await world.call('POST', `/v2/provider/orders/${order.id}/join-code`, {}, { authorization: `Bearer ${provider.token}` })).json()) as { code: string }
    hosted = await world.joined(owner, code.code, device('desktop', 'Hosted VM'))
  })
  afterAll(async () => {
    await world.close()
  })

  it('pages and the API, as a bearer, a cookie or a cookie beside another bearer', async () => {
    const ways: [string, Record<string, string>][] = [
      ['bearer', asBearer(hosted.token)],
      ['cookie', asCookie(hosted.token)],
      ['cookie + a junk bearer', { ...asCookie(hosted.token), authorization: 'Bearer !!' }],
      ['cookie + the provider’s bearer', { ...asCookie(hosted.token), ...asBearer(theProvider) }],
      ['cookie + a non-bearer authorization', { ...asCookie(hosted.token), authorization: 'Basic eDp5' }]
    ]
    for (const [label, headers] of ways) {
      for (const p of ['/v2/me', '/v2/me/desktops', '/me', '/me/account', '/account']) {
        const res = await world.call('GET', p, undefined, { accept: 'text/html', ...headers })
        const text = await res.text()
        for (const secret of ['Secret Mac', owner.deviceId]) expect(text, `${label} ${p}`).not.toContain(secret)
      }
      const patch = await world.call('PATCH', '/v2/me', { displayName: 'Taken over' }, headers)
      if (label !== 'cookie + the provider’s bearer') expect(patch.status, label).not.toBe(200)
    }
    expect(world.v2.accounts.get(owner.username)?.displayName).not.toBe('Taken over')
  })
})
