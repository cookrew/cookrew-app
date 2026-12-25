// THE OWNER'S OWN DOOR AT THE MACHINE'S REAL GATE (main/owner-door.ts, mobile-server.ts ·
// handle). Driven through the real `handle`, as the listeners run it: a request that came
// through the door is the owner on every route, with no token, in strict mode too; the very
// same request off a listener is a stranger. The door is the only thing that differs.
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MachineGauges } from '../src/shared/machine-gauges'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { askedFrom } from '../src/main/mobile-api'
import { createOwnerDoor, OWNER_DOOR_SCHEME } from '../src/main/owner-door'
import { createAdmittedDeviceStore } from '../src/main/admitted-devices'
import { tempBase } from './support/idv2'

const READING: MachineGauges = { at: 7, cpuPercent: 34, memory: null, disk: null, gpuPercent: null, gpuAbsent: false }
const read = vi.hoisted(() => vi.fn())
vi.mock('../src/main/machine-gauges', async (original) => ({
  ...(await original<typeof import('../src/main/machine-gauges')>()),
  sharedGaugeWatch: () => ({ read })
}))

const ROOT = 'the-root-pairing-token-abcdefgh'
const AT = `${OWNER_DOOR_SCHEME}://this`

let temp: { base: string; clean: () => void }
const servers: http.Server[] = []
beforeEach(() => {
  temp = tempBase()
  read.mockReset()
  read.mockResolvedValue(READING)
})
afterEach(() => {
  temp.clean()
  for (const server of servers.splice(0)) server.close()
})

const checked: Array<{ name: string; dir: string }> = []

const depsOf = (strict: boolean): MobileServerDeps =>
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
    ops: {
      listWorkspaces: () => ({ workspaces: [{ id: 'w1', name: 'Cookrew' }], activeId: 'w1' }),
      checkWorkspace: (name: string, dir: string) => {
        checked.push({ name, dir })
        return { ok: true }
      },
      onUiCommand: () => () => undefined
    },
    presets: [],
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: ROOT,
    wallToken: 'the-read-only-wall-token-abcdefg',
    perDeviceOnly: () => strict,
    pageDir: '/nonexistent',
    identity: { account: () => null, registryOrigin: () => 'https://cookrew.dev', admitted: createAdmittedDeviceStore({ base: temp.base }) }
  }) as unknown as MobileServerDeps

/** The machine's handler on a server, as startMobileServer makes it. */
function machine(strict = false): http.Server {
  const deps = depsOf(strict)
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

describe('through the owner’s own door', () => {
  it('a read needs no token', async () => {
    const answer = await createOwnerDoor(machine()).handle(new Request(`${AT}/api/fleet/gauges`))
    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual(READING)
  })

  it('a write needs none either, and reaches the same operation a paired phone’s does', async () => {
    checked.length = 0
    const door = createOwnerDoor(machine())
    const answer = await door.handle(
      new Request(`${AT}/api/workspaces/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Notes', dir: '/tmp/notes' }) })
    )
    expect(answer.status).toBe(200)
    expect(await answer.json()).toEqual({ ok: true })
    expect(checked).toEqual([{ name: 'Notes', dir: '/tmp/notes' }])
  })

  it('the owner’s window is the owner where the root token is demoted too', async () => {
    const door = createOwnerDoor(machine(true))
    expect((await door.handle(new Request(`${AT}/api/fleet/gauges`))).status).toBe(200)
    expect((await door.handle(new Request(`${AT}/api/workspaces`))).status).toBe(200)
  })

  it('says what its credential is worth as a pairing', async () => {
    const answer = await createOwnerDoor(machine()).handle(new Request(`${AT}/api/auth/status`))
    expect(await answer.json()).toMatchObject({ scope: 'pairing', canWrite: true })
  })
})

describe('the same requests off a listener, on loopback, with no token', () => {
  it('are refused: being this machine earns nothing, the door does', async () => {
    const at = await listening(machine())
    expect((await fetch(`${at}/api/fleet/gauges`)).status).toBe(401)
    expect((await fetch(`${at}/api/workspaces`)).status).toBe(401)
    const write = await fetch(`${at}/api/workspaces/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Notes","dir":"/tmp/notes"}' })
    expect(write.status).toBe(401)
    expect(read).not.toHaveBeenCalled()
  })

  it('and answered with the pairing token, as before', async () => {
    const at = await listening(machine())
    const answer = await fetch(`${at}/api/fleet/gauges`, { headers: { authorization: `Bearer ${ROOT}` } })
    expect(answer.status).toBe(200)
  })

  it('a header cannot make a request the owner’s: the mark is the stream it came on', async () => {
    const at = await listening(machine())
    const answer = await fetch(`${at}/api/fleet/gauges`, { headers: { 'x-cookrew-owner-door': '1', 'x-cookrew-own': '1', host: '127.0.0.1' } })
    expect(answer.status).toBe(401)
  })
})

describe('who did a thing, as a route records it', () => {
  it('through the owner’s door it is the window’s, as its channel said: never a phone’s or a page’s', async () => {
    let said: string | null = null
    const server = http.createServer((request, response) => {
      said = askedFrom(request)
      response.end('ok')
    })
    servers.push(server)
    await createOwnerDoor(server).handle(new Request(`${AT}/api/browser/c1/handback`, { method: 'POST', body: '{}' }))
    expect(said).toBe('desktop')
    // The same route asked off the listener on loopback is a page this machine served.
    const at = await listening(server)
    await fetch(`${at}/api/browser/c1/handback`, { method: 'POST', body: '{}' })
    expect(said).toBe('console')
  })

  it('another device is a phone, by its address or by the relay’s marker', () => {
    expect(askedFrom({ socket: { remoteAddress: '192.168.2.77' }, headers: {} })).toBe('phone')
    expect(askedFrom({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-cookrew-relay': '1' } })).toBe('phone')
    expect(askedFrom({ socket: { remoteAddress: '127.0.0.1' }, headers: {} })).toBe('console')
  })
})
