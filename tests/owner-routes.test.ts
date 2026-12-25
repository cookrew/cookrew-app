// WHAT ONLY THE MACHINE'S OWN WINDOW HAD, ON EVERY DOOR OF THE OWNER'S (main/owner-routes.ts;
// owner 2026-12-26: open them, with what the native phone app may do). Driven through the real
// `handle`, as the listeners run it: who may ask each, what each asks of the machine, and that
// the window's own door asks the same operations with no token.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createOwnerDoor, OWNER_DOOR_SCHEME } from '../src/main/owner-door'
import { OWNER_ONLY, SEALED_ONLY, type OwnerOps } from '../src/main/owner-routes'
import { SEALED_V2_HEADER, sealProofHeaders } from '../src/main/seal-proof'
import { createAdmittedDeviceStore } from '../src/main/admitted-devices'
import { tempBase } from './support/idv2'

const ROOT = 'the-root-pairing-token-abcdefgh'
const WALL = 'the-read-only-wall-token-abcdefg'
const AT = `${OWNER_DOOR_SCHEME}://this`

let temp: { base: string; clean: () => void }
const servers: http.Server[] = []
beforeEach(() => {
  temp = tempBase()
})
afterEach(() => {
  temp.clean()
  for (const server of servers.splice(0)) server.close()
})

/** The machine's operations, each noting what it was asked. */
function recording(): { ops: OwnerOps; asked: Array<[string, ...unknown[]]> } {
  const asked: Array<[string, ...unknown[]]> = []
  const note = <T>(name: string, answer: T) => (...args: unknown[]): T => {
    asked.push([name, ...args])
    return answer
  }
  const ops: OwnerOps = {
    notifications: { get: note('notifications.get', true), set: (on, here) => note('notifications.set', on)(on, here) },
    telemetry: { status: note('telemetry.status', { on: true, installId: 'i1' }), set: note('telemetry.set', { on: false, installId: 'i1' }) },
    doors: { moved: note('doors.moved', [{ slug: 'reviewers' }]), takeBack: note('doors.takeBack', { ok: true }), clearMoved: note('doors.clearMoved', { ok: true }) },
    agentsPage: note('agentsPage', { rows: [{ id: 'claude' }] }),
    launch: { status: note('launch.status', { choices: {} }), save: note('launch.save', { ok: true }), live: note('launch.live', { magpie: true }), setLive: note('launch.setLive', { ok: true }) },
    sandboxShare: {
      start: note('sandboxShare.start', { ok: true }),
      list: note('sandboxShare.list', { shares: [] }),
      review: note('sandboxShare.review', { ok: true, reviewId: 'r1' }),
      apply: note('sandboxShare.apply', { ok: true })
    },
    access: {
      state: note('access.state', { active: { host: 'models.example' } }),
      save: note('access.save', { ok: true }),
      clear: note('access.clear', { active: null }),
      simple: note('access.simple', { ok: true, restarted: true }),
      simpleOffer: note('access.simpleOffer', true)
    },
    routeShare: {
      list: note('routeShare.list', { ok: true, keys: [] }),
      issue: note('routeShare.issue', { ok: true, key: 'the-key' }),
      revoke: note('routeShare.revoke', { ok: true }),
      resolve: note('routeShare.resolve', { ok: true }),
      clear: note('routeShare.clear', { ok: true }),
      done: note('routeShare.done', { ok: true })
    }
  }
  return { ops, asked }
}

const depsOf = (ops: OwnerOps | null): MobileServerDeps =>
  ({
    multiInstance: () => false,
    store: {
      focusedId: 'w1',
      focusedState: { nodes: [], edges: [] },
      workspaceState: () => ({ nodes: [], edges: [] }),
      list: () => ({ workspaces: [] }),
      bySlug: () => undefined,
      on: () => () => undefined
    },
    ptys: { get: () => null, on: () => () => undefined },
    turns: { list: () => [], on: () => () => undefined },
    activity: { on: () => () => undefined },
    events: { on: () => () => undefined },
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w1' }), onUiCommand: () => () => undefined },
    presets: [],
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: ROOT,
    wallToken: WALL,
    perDeviceOnly: () => false,
    pageDir: '/nonexistent',
    identity: { account: () => null, registryOrigin: () => 'https://cookrew.dev', admitted: createAdmittedDeviceStore({ base: temp.base }) },
    ownerOps: () => ops
  }) as unknown as MobileServerDeps

function machine(ops: OwnerOps | null): http.Server {
  const deps = depsOf(ops)
  const server = http.createServer((request, response) => {
    void handle(request, response, deps).catch((error: Error) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: error.message }))
    })
  })
  servers.push(server)
  return server
}

async function listening(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

const json = { 'content-type': 'application/json' }
const paired = { authorization: `Bearer ${ROOT}` }
/** The owner inside a sealed session: what the native phone app is. */
const sealed = { ...paired, ...sealProofHeaders(), [SEALED_V2_HEADER]: '1' }
const send = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

/** Every route: how it is asked, and what it asks of the machine. */
const ROUTES: Array<{ method: string; path: string; body?: unknown; asks: [string, ...unknown[]]; sealed?: true }> = [
  { method: 'GET', path: '/api/machine/notifications', asks: ['notifications.get'] },
  { method: 'GET', path: '/api/machine/telemetry', asks: ['telemetry.status'] },
  { method: 'PUT', path: '/api/machine/telemetry', body: { on: false }, asks: ['telemetry.set', false] },
  { method: 'GET', path: '/api/machine/doors/moved', asks: ['doors.moved'] },
  { method: 'POST', path: '/api/machine/doors/take-back', body: { slug: 'reviewers' }, asks: ['doors.takeBack', 'reviewers'] },
  { method: 'POST', path: '/api/machine/doors/moved-clear', body: { slug: 'reviewers' }, asks: ['doors.clearMoved', 'reviewers'] },
  { method: 'GET', path: '/api/machine/agents', asks: ['agentsPage'] },
  { method: 'GET', path: '/api/machine/launch', asks: ['launch.status'] },
  { method: 'PUT', path: '/api/machine/launch', body: { a: 1 }, asks: ['launch.save', { a: 1 }] },
  { method: 'GET', path: '/api/machine/launch/live', asks: ['launch.live'] },
  { method: 'PUT', path: '/api/machine/launch/live', body: { magpie: false }, asks: ['launch.setLive', { magpie: false }] },
  { method: 'GET', path: '/api/machine/sandbox-share?workspace=w1', asks: ['sandboxShare.list', 'w1'] },
  { method: 'POST', path: '/api/machine/sandbox-share/start', body: { workspaceId: 'w1', deviceId: 'd1', options: { x: 1 } }, asks: ['sandboxShare.start', 'w1', 'd1', { x: 1 }] },
  { method: 'POST', path: '/api/machine/sandbox-share/review', body: { workspaceId: 'w1', deviceId: 'd1' }, asks: ['sandboxShare.review', 'w1', 'd1'] },
  { method: 'POST', path: '/api/machine/sandbox-share/apply', body: { workspaceId: 'w1', deviceId: 'd1', reviewId: 'r1' }, asks: ['sandboxShare.apply', 'w1', 'd1', 'r1'] },
  { method: 'GET', path: '/api/machine/access', asks: ['access.state'], sealed: true },
  { method: 'PUT', path: '/api/machine/access', body: { baseUrl: 'https://models.example', key: 'k' }, asks: ['access.save', { baseUrl: 'https://models.example', key: 'k' }], sealed: true },
  { method: 'DELETE', path: '/api/machine/access', asks: ['access.clear'], sealed: true },
  { method: 'GET', path: '/api/machine/access/simple?terminal=t1', asks: ['access.simpleOffer', 't1'], sealed: true },
  { method: 'POST', path: '/api/machine/access/simple', body: { terminalId: 't1' }, asks: ['access.simple', { terminalId: 't1' }], sealed: true },
  { method: 'GET', path: '/api/machine/route-share', asks: ['routeShare.list'], sealed: true },
  { method: 'POST', path: '/api/machine/route-share/issue', body: { device: 'Phone', dailyUsd: 5 }, asks: ['routeShare.issue', { device: 'Phone', dailyUsd: 5 }], sealed: true },
  { method: 'POST', path: '/api/machine/route-share/revoke', body: { arg: 'k1' }, asks: ['routeShare.revoke', 'k1'], sealed: true },
  { method: 'POST', path: '/api/machine/route-share/resolve', body: { arg: 'Phone' }, asks: ['routeShare.resolve', 'Phone'], sealed: true },
  { method: 'POST', path: '/api/machine/route-share/clear', body: { arg: 'Phone' }, asks: ['routeShare.clear', 'Phone'], sealed: true },
  { method: 'POST', path: '/api/machine/route-share/done', body: { arg: 'k1' }, asks: ['routeShare.done', 'k1'], sealed: true }
]

describe('the owner’s routes', () => {
  it.each(ROUTES)('$method $path asks the machine once, for the owner', async (route) => {
    const { ops, asked } = recording()
    const at = await listening(machine(ops))
    const answer = await fetch(`${at}${route.path}`, { ...send(route.method, route.body), headers: { ...(route.sealed ? sealed : paired), ...json } })
    expect(answer.status).toBe(200)
    expect(asked).toEqual([route.asks])
  })

  it.each(ROUTES)('$method $path through the window’s own door: the same operation, with no token', async (route) => {
    const { ops, asked } = recording()
    const answer = await createOwnerDoor(machine(ops)).handle(new Request(`${AT}${route.path}`, { ...send(route.method, route.body), headers: json }))
    expect(answer.status).toBe(200)
    expect(asked).toEqual([route.asks])
  })

  it.each(ROUTES)('$method $path is nobody else’s: no token and the wall’s token ask nothing', async (route) => {
    const { ops, asked } = recording()
    const at = await listening(machine(ops))
    const strangers: Record<string, string>[] = [{}, { authorization: `Bearer ${WALL}` }, { authorization: `Bearer ${WALL}`, ...sealProofHeaders(), [SEALED_V2_HEADER]: '1' }]
    for (const headers of strangers) {
      const answer = await fetch(`${at}${route.path}`, { ...send(route.method, route.body), headers: { ...headers, ...json } })
      expect(answer.status).toBe(401)
      const said = await answer.text()
      expect(said).not.toContain('models.example')
      expect(said).not.toContain('the-key')
    }
    expect(asked).toEqual([])
  })

  it.each(ROUTES.filter((route) => route.sealed))('$method $path names an endpoint or carries a key: a plain line reads none of it', async (route) => {
    const { ops, asked } = recording()
    const at = await listening(machine(ops))
    // The owner's token on a line that is not sealed, and with a proof it wrote itself.
    const plain: Record<string, string>[] = [paired, { ...paired, [SEALED_V2_HEADER]: '1', 'x-cookrew-sealed': 'forged' }]
    for (const headers of plain) {
      const answer = await fetch(`${at}${route.path}`, { ...send(route.method, route.body), headers: { ...headers, ...json } })
      expect(answer.status).toBe(403)
      expect(await answer.json()).toEqual({ error: SEALED_ONLY })
    }
    expect(asked).toEqual([])
  })

  it('says whose they are to a device that is not the owner’s', async () => {
    const at = await listening(machine(recording().ops))
    expect(await (await fetch(`${at}/api/machine/notifications`)).json()).toMatchObject({ error: expect.any(String) })
    const write = await fetch(`${at}/api/machine/notifications`, { ...send('PUT', { on: true }), headers: json })
    expect(write.status).toBe(401)
    expect(OWNER_ONLY).toContain('owner')
  })
})

describe('a notification switched on', () => {
  it('opens this machine’s settings only where the person sits at it', async () => {
    const { ops, asked } = recording()
    const server = machine(ops)
    const at = await listening(server)
    const byPhone = await fetch(`${at}/api/machine/notifications`, { ...send('PUT', { on: true }), headers: { ...paired, ...json } })
    expect(await byPhone.json()).toEqual({ on: true })
    const byWindow = await createOwnerDoor(server).handle(new Request(`${AT}/api/machine/notifications`, { ...send('PUT', { on: true }), headers: json }))
    expect(await byWindow.json()).toEqual({ on: true })
    expect(asked).toEqual([
      ['notifications.set', true, false],
      ['notifications.set', true, true]
    ])
  })

  it('is on or off, and nothing else', async () => {
    const { ops, asked } = recording()
    const at = await listening(machine(ops))
    const answer = await fetch(`${at}/api/machine/notifications`, { ...send('PUT', { on: 'yes' }), headers: { ...paired, ...json } })
    expect(answer.status).toBe(400)
    expect(await answer.json()).toEqual({ error: 'Notifications are on or off' })
    expect(asked).toEqual([])
  })
})

describe('the answers', () => {
  it('are the machine’s own, a refusal in its words', async () => {
    const { ops } = recording()
    ops.launch.save = () => {
      throw new Error('A launch line needs a harness.')
    }
    ops.doors.moved = () => undefined
    const at = await listening(machine(ops))
    const refused = await fetch(`${at}/api/machine/launch`, { ...send('PUT', {}), headers: { ...paired, ...json } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'A launch line needs a harness.' })
    expect(await (await fetch(`${at}/api/machine/doors/moved`, { headers: paired })).json()).toBeNull()
    expect(await (await fetch(`${at}/api/machine/access/simple?terminal=t1`, { headers: sealed })).json()).toEqual({ offer: true })
  })

  it('wait for the machine to have started, and know no other path', async () => {
    const starting = await listening(machine(null))
    expect((await fetch(`${starting}/api/machine/telemetry`, { headers: paired })).status).toBe(503)
    const at = await listening(machine(recording().ops))
    expect((await fetch(`${at}/api/machine/nothing`, { headers: paired })).status).toBe(404)
    expect((await fetch(`${at}/api/machine/route-share/mint`, { ...send('POST', {}), headers: { ...sealed, ...json } })).status).toBe(404)
  })
})
