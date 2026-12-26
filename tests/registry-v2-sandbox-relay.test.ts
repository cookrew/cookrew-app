import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2, type V2Identity } from '../registry/src/v2-routes'
import { CANVAS_DEVICE_HEADER, CANVAS_DEVICE_NAME_HEADER, GUEST_HEADER, GUEST_ROOMS_PER_ACCOUNT, allowedRequestHeaders } from '../registry/src/v2-canvas-relay'
import { RELAY_MACHINE_HEADER, RELAY_ROUTE_HEADER, RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { decodeFrame, encodeFrame } from '../src/shared/relay-frame'

/**
 * A GUEST AT A SANDBOX, THROUGH THE CANVAS RELAY (S6).
 *
 * The relay admits a caller to a machine of ANOTHER account only when that
 * machine is a sandbox listing the caller as a guest, and says so on every
 * relayed request in a header no caller may write. The machine still asks for
 * the guest pass; the header is a hint for it, never the authority.
 */

const PASSWORD = 'correct horse battery staple'

type Kind = 'desktop' | 'phone' | 'browser'
const device = (kind: Kind = 'desktop', name = 'Mac mini') => ({
  id: randomUUID(),
  kind,
  name,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') }
})

let origin = ''
let dir = ''
let server: Server
let v2: V2Identity
const links: (() => void)[] = []

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'v2-sandbox-relay-'))
  server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2: (v2 = createV2(dir, {
      secondStep: 'legacy',
      limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000, joinPerMinute: 1000, joinCodesPerHour: 1000 }
    }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  for (const close of links.splice(0)) close()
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
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual'
  })
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
const bodyOf = async <T>(res: Response): Promise<T> => (await res.json()) as T

interface Signed {
  username: string
  token: string
  deviceId: string
}

let made = 0
async function host(prefix = 'rown'): Promise<Signed> {
  const username = `${prefix}${++made}`
  const desk = device()
  const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: desk })
  expect(res.status).toBe(201)
  return { username, token: (await bodyOf<{ session: { token: string } }>(res)).session.token, deviceId: desk.id }
}

async function joinWith(owner: Signed, body: Record<string, unknown>, joining: ReturnType<typeof device>): Promise<Signed> {
  const minted = await call('POST', '/v2/me/join-codes', body, bearer(owner.token))
  expect(minted.status).toBe(201)
  const res = await call('POST', '/v2/join', { code: (await bodyOf<{ code: string }>(minted)).code, device: joining })
  expect(res.status).toBe(201)
  return { username: owner.username, token: (await bodyOf<{ token: string }>(res)).token, deviceId: joining.id }
}

const sandboxOf = (owner: Signed): Promise<Signed> => joinWith(owner, { purpose: 'sandbox' }, device('desktop', 'Sandbox'))
const invite = async (owner: Signed, vm: Signed, usernames: string[]): Promise<void> => {
  expect((await call('PUT', `/v2/me/sandboxes/${vm.deviceId}/guests`, { usernames }, bearer(owner.token))).status).toBe(200)
}

/**
 * THE SANDBOX'S LINE, as small as it can be: every request it is sent is
 * answered with the headers it arrived with, except `/api/room/stream`, which
 * is never answered (an exchange held open, as the room's SSE stream holds one).
 */
async function link(vm: Signed): Promise<void> {
  const address = `${origin}/v2/canvas/link/${vm.deviceId}`
  const headers = { authorization: `Bearer ${vm.token}` }
  const up = httpRequest(address, { method: 'POST', headers }, () => undefined)
  const send = (line: string): void => {
    if (!up.writableEnded) up.write(`${line}\n`)
  }
  const opens = new Map<string, { path: string; headers: Record<string, string> }>()
  let ready: () => void = () => undefined
  const isReady = new Promise<void>((resolve) => {
    ready = resolve
  })
  const down = httpRequest(address, { method: 'GET', headers }, (res) => {
    let buffer = ''
    res.setEncoding('utf8')
    res.on('data', (text: string) => {
      buffer += text
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        const frame = line === '' ? null : decodeFrame(line)
        if (!frame) continue
        if (frame.t === 'ready') ready()
        else if (frame.t === 'ping') send(encodeFrame({ t: 'pong', at: frame.at }))
        else if (frame.t === 'open') opens.set(frame.id, { path: frame.path, headers: frame.headers })
        else if (frame.t === 'body' && frame.done === true) {
          const opened = opens.get(frame.id)
          opens.delete(frame.id)
          if (!opened || opened.path.startsWith('/api/room/stream')) continue
          const data = Buffer.from(JSON.stringify(opened)).toString('base64')
          send(encodeFrame({ t: 'head', id: frame.id, status: 200, headers: { 'content-type': 'application/json' } }))
          send(encodeFrame({ t: 'chunk', id: frame.id, data }))
          send(encodeFrame({ t: 'end', id: frame.id }))
        }
      }
    })
  })
  down.on('error', () => undefined)
  up.on('error', () => undefined)
  down.end()
  links.push(() => {
    up.destroy()
    down.destroy()
  })
  await isReady
}

const relayed = (who: Signed, deviceId: string, route = 'api/room', headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> =>
  fetch(`${origin}/api/m/${deviceId}/${route}`, { headers: { [RELAY_SESSION_HEADER]: who.token, ...headers }, ...(signal ? { signal } : {}) })

const seen = async (res: Response): Promise<Record<string, string>> => {
  expect(res.status).toBe(200)
  return (await bodyOf<{ headers: Record<string, string> }>(res)).headers
}

describe('the relay admits a listed guest to one sandbox of another account', () => {
  it('carries the guest’s requests, saying who the guest is', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    const headers = await seen(await relayed(ana, vm.deviceId, 'api/room', { [GUEST_HEADER]: 'someone-else', [CANVAS_DEVICE_NAME_HEADER]: 'Owner Mac' }))
    expect(headers[GUEST_HEADER]).toBe(ana.username)
    // A guest is not a device of the account: no device header is said for it, and a forged one is dropped.
    expect(headers[CANVAS_DEVICE_HEADER]).toBeUndefined()
    expect(headers[CANVAS_DEVICE_NAME_HEADER]).toBeUndefined()
  })

  it('reads as not there for anyone else, and for a guest taken off the list', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    const bo = await host('rbo')
    await invite(owner, vm, [ana.username])
    expect((await relayed(bo, vm.deviceId)).status).toBe(404)
    expect((await relayed(ana, owner.deviceId)).status).toBe(404)
    await invite(owner, vm, [])
    expect((await relayed(ana, vm.deviceId)).status).toBe(404)
  })

  it('a sandbox of the guest’s account is no guest', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    const anaBox = await sandboxOf(ana)
    await invite(owner, vm, [ana.username])
    expect((await relayed(anaBox, vm.deviceId)).status).toBe(404)
  })

  it('the owner reaching their own sandbox is no guest, and cannot be said to be one', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const headers = await seen(await relayed(owner, vm.deviceId, 'api/room', { [GUEST_HEADER]: 'rana-forged' }))
    expect(headers[GUEST_HEADER]).toBeUndefined()
    expect(headers[CANVAS_DEVICE_HEADER]).toBe(owner.deviceId)
  })

  it('strips a caller’s guest header from every relayed request', () => {
    expect(allowedRequestHeaders({ [GUEST_HEADER]: 'x', 'x-app': 'y' })).toEqual({ 'x-app': 'y' })
  })

  it(`holds one guest account to ${GUEST_ROOMS_PER_ACCOUNT} rooms at once`, async () => {
    const owner = await host()
    const ana = await host('rana')
    const rooms: Signed[] = []
    for (let i = 0; i <= GUEST_ROOMS_PER_ACCOUNT; i += 1) {
      const vm = await sandboxOf(owner)
      await link(vm)
      await invite(owner, vm, [ana.username])
      rooms.push(vm)
    }
    const stop = new AbortController()
    const held = rooms.slice(0, GUEST_ROOMS_PER_ACCOUNT).map((vm) => relayed(ana, vm.deviceId, 'api/room/stream?after=0', {}, stop.signal).catch(() => null))
    // Let the held exchanges reach their lines before the next room is asked for.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const over = await relayed(ana, rooms[GUEST_ROOMS_PER_ACCOUNT].deviceId)
    expect(over.status).toBe(429)
    expect((await bodyOf<{ error: string }>(over)).error).toBe('too_many_rooms')
    // A room already open takes another request.
    expect((await relayed(ana, rooms[0].deviceId)).status).toBe(200)
    stop.abort()
    await Promise.all(held)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect((await relayed(ana, rooms[GUEST_ROOMS_PER_ACCOUNT].deviceId)).status).toBe(200)
  })
})

describe('M3 · a guest speaks only the member’s routes (shared/room-guest-routes.ts)', () => {
  const post = (who: Signed, deviceId: string, route: string, method = 'POST'): Promise<Response> =>
    fetch(`${origin}/api/m/${deviceId}/${route}`, { method, headers: { [RELAY_SESSION_HEADER]: who.token }, body: '{}' })

  it('passes the room’s chat and the card routes, each by its one method, before the machine is asked', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    for (const route of ['api/room', 'api/room/messages?after=2&limit=50', 'api/room/diff', 'api/room/cards', 'api/room/cards/b-1/thumb', 'api/room/cards/n_1/note']) {
      expect((await relayed(ana, vm.deviceId, route)).status, route).toBe(200)
    }
    // A line said, a note written or made, a browser card operated (whether this member may is the sandbox's call).
    for (const route of ['api/room/messages', 'api/room/cards/n_1/note', 'api/room/cards', 'api/room/cards/b-1/browse']) {
      expect((await post(ana, vm.deviceId, route)).status, `POST ${route}`).toBe(200)
    }
    // The one-address form is held to the same list.
    const oneRoom = await fetch(`${origin}/api/m`, { headers: { [RELAY_SESSION_HEADER]: ana.token, [RELAY_MACHINE_HEADER]: vm.deviceId, [RELAY_ROUTE_HEADER]: '/api/room/cards' } })
    expect(oneRoom.status).toBe(200)
  })

  it('passes the room’s canvas READ (owner 2026-12-10): its workspace, stream, each card’s picture and turns, by GET only', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    for (const route of [
      'api/workspace',
      'api/workspaces',
      'api/activity',
      'api/events',
      'api/fleet/stream',
      'api/terminal/t1/stream?limit=20',
      'api/terminal/t1/stream/open',
      'api/terminal/t1/stream/live',
      'api/terminal/t1/stream/index?before=u1&limit=100',
      'api/terminal/t1/turns',
      'api/terminal/t1/turns?limit=50',
      'api/terminal/t1/trace?afterIndex=3',
      'api/terminal/t1/trace/index?afterIndex=3',
      'api/terminal/t1/latest'
    ]) {
      expect((await relayed(ana, vm.deviceId, route)).status, route).toBe(200)
    }
  })

  it('refuses every terminal, LIVE, file, setting and secret route, and anything off the table, as not there', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    const refused = [
      // terminals and LIVE
      'api/terminal/t1/output',
      'api/terminal/t1/stream/index',
      'api/terminal/t1/stream/index?limit=500',
      'api/terminal/t1/stream/index?before=u1&limit=5000',
      'api/events?board=1',
      'api/events?route=2',
      'api/terminal/t1.x/turns',
      'api/terminal-session',
      'api/state',
      'api/watch/cards',
      // files and other diffs
      'api/files/raw?path=/etc/passwd',
      'api/files/list',
      'api/files/roots',
      'api/artifact/a1',
      'api/git',
      'api/image',
      // settings, secrets, the rest of the machine
      'api/secrets',
      'api/tuning',
      'api/route',
      'api/fleet',
      'api/sandboxes',
      'api/browser/b-1/stream',
      // a browser's picture is not a member's yet (deferred: the sandbox answers it below the member's branch)
      'api/browser/b-1/thumb',
      'api/browser/thumbs?ids=b-1',
      '~seal/hello',
      // off the table's shapes
      'api/roomy',
      'api/room/echo',
      'api/room/x?a=<b>',
      'api/room/cards/b.1/thumb',
      'api/room/cards/b-1/thumb?x=1',
      'api/room/cards/b-1/evaluate',
      'api/room/cards/b-1/note/extra',
      'api/room/cards/b-1/grants',
      'api/room/cards/b-1/browse'
    ]
    for (const route of refused) expect((await relayed(ana, vm.deviceId, route)).status, route).toBe(404)
    for (const route of [
      'api/terminal/t1/input',
      'api/terminal/t1/ask',
      'api/terminal/t1/raw',
      'api/terminal/t1/resize',
      'api/workspace',
      'api/workspaces',
      'api/terminals',
      'api/nodes',
      'api/nodes/n_1',
      'api/room/cards/b-1/thumb',
      // A browser is operated through `browse` alone; the owner's grant route is never a guest's.
      'api/room/cards/b-1/navigate',
      'api/room/cards/b-1/click',
      'api/room/cards/b-1/type',
      'api/room/cards/b-1/grants',
      'api/room/cards/b-1/browse?x=1'
    ]) {
      expect((await post(ana, vm.deviceId, route)).status, `POST ${route}`).toBe(404)
    }
    // A read route by a write method, and a write route by another one.
    expect((await post(ana, vm.deviceId, 'api/room/cards/n_1/note', 'PUT')).status).toBe(404)
    expect((await post(ana, vm.deviceId, 'api/room/messages', 'PUT')).status).toBe(404)
    const one = await fetch(`${origin}/api/m`, { headers: { [RELAY_SESSION_HEADER]: ana.token, [RELAY_MACHINE_HEADER]: vm.deviceId, [RELAY_ROUTE_HEADER]: '/api/terminal/t1/output' } })
    expect(one.status).toBe(404)
    // The owner is held to nothing of the kind.
    expect((await relayed(owner, vm.deviceId, 'api/terminal/t1/output')).status).toBe(200)
  })

  it('refuses a member the moment the owner removes them, card routes included', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    expect((await relayed(ana, vm.deviceId, 'api/room/cards')).status).toBe(200)
    await invite(owner, vm, [])
    expect((await relayed(ana, vm.deviceId, 'api/room/cards')).status).toBe(404)
    expect((await relayed(ana, vm.deviceId, 'api/room/cards/n_1/note')).status).toBe(404)
  })
})

describe('M2 · a guest’s open exchanges end when the guest’s standing does', () => {
  const holdOpen = (who: Signed, vm: Signed): Promise<number> =>
    relayed(who, vm.deviceId, 'api/room/stream?after=0').then(
      (res) => res.status,
      () => -1
    )
  const settles = async (pending: Promise<number>): Promise<number> =>
    Promise.race([pending, new Promise<number>((resolve) => setTimeout(() => resolve(0), 3000))])

  it('when the guest is taken off the list', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    const held = holdOpen(ana, vm)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await invite(owner, vm, [])
    expect(await settles(held)).toBe(403)
  })

  it('when the sandbox is torn down', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    await invite(owner, vm, [ana.username])
    const held = holdOpen(ana, vm)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect((await call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(owner.token))).status).toBe(204)
    expect(await settles(held)).not.toBe(0)
  })

  it('when the guest’s own device is revoked, and when an account is closed', async () => {
    const owner = await host()
    const vm = await sandboxOf(owner)
    await link(vm)
    const ana = await host('rana')
    const phone = await joinWith(ana, { current: PASSWORD }, device('phone', 'iPhone'))
    await invite(owner, vm, [ana.username])
    const fromPhone = holdOpen(phone, vm)
    const fromDesk = holdOpen(ana, vm)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect((await call('DELETE', `/v2/me/devices/${phone.deviceId}`, { current: PASSWORD }, bearer(ana.token))).status).toBe(204)
    expect(await settles(fromPhone)).toBe(403)
    expect(v2.accounts.close(ana.username)).toBe(true)
    expect(await settles(fromDesk)).toBe(403)
  })
})
