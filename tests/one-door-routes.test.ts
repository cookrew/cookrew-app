// WHAT THE OWNER'S WINDOW HAD AND EVERY OTHER DEVICE WENT WITHOUT (owner 2026-12-25: the same
// machine is the same from every device). Each of these was answered one way on the window's
// channel and another, or not at all, on the route a phone, the console and another machine
// ask. Driven through the real `handle`, as the listeners run it.
import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createOwnerDoor, OWNER_DOOR_SCHEME } from '../src/main/owner-door'
import { createAdmittedDeviceStore } from '../src/main/admitted-devices'
import { tempBase } from './support/idv2'

const ROOT = 'the-root-pairing-token-abcdefgh'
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

const depsOf = (more: Partial<MobileServerDeps>): MobileServerDeps =>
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
    presets: [{ name: 'Claude Code', command: 'claude' }],
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: ROOT,
    wallToken: 'the-read-only-wall-token-abcdefg',
    perDeviceOnly: () => false,
    pageDir: '/nonexistent',
    identity: { account: () => null, registryOrigin: () => 'https://cookrew.dev', admitted: createAdmittedDeviceStore({ base: temp.base }) },
    ...more
  }) as unknown as MobileServerDeps

function machine(more: Partial<MobileServerDeps>): http.Server {
  const deps = depsOf(more)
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

const paired = { headers: { authorization: `Bearer ${ROOT}` } }

describe('the presets a new agent can be made of', () => {
  const listed = [
    { name: 'Claude Code', command: 'claude' },
    { name: 'Reviewers', command: 'cookrew call · Reviewers' }
  ]

  it('are the same list on every door: the saved templates after the harness presets', async () => {
    const server = machine({ presetList: () => listed })
    const byDoor = await (await createOwnerDoor(server).handle(new Request(`${AT}/api/presets`))).json()
    const byPhone = await (await fetch(`${await listening(server)}/api/presets`, paired)).json()
    expect(byDoor).toEqual(listed)
    expect(byPhone).toEqual(listed)
  })

  it('are the harness presets alone where a server was given no list', async () => {
    const answer = await createOwnerDoor(machine({})).handle(new Request(`${AT}/api/presets`))
    expect(await answer.json()).toEqual([{ name: 'Claude Code', command: 'claude' }])
  })
})

describe('the machine’s voice for spoken replies', () => {
  const voice = {
    warmed: 0,
    available: () => true,
    warm() {
      this.warmed += 1
    },
    stop: () => undefined,
    speak: async (text: string) => ({ type: 'audio/wav', audio: new TextEncoder().encode(`said:${text}`) })
  }

  it('is a server’s to answer with: every device hears it, not the owner’s window alone', async () => {
    const server = machine({ speak: voice as unknown as MobileServerDeps['speak'] })
    const at = await listening(server)
    expect(await (await fetch(`${at}/api/speak`, paired)).json()).toEqual({ available: true })
    const spoken = await fetch(`${at}/api/speak`, { method: 'POST', headers: { ...paired.headers, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello', lang: 'en' }) })
    expect(spoken.status).toBe(200)
    expect(spoken.headers.get('content-type')).toBe('audio/wav')
    expect(await spoken.text()).toBe('said:hello')
    expect(voice.warmed).toBe(1)
  })

  it('says it has none where the machine has none', async () => {
    const at = await listening(machine({}))
    expect(await (await fetch(`${at}/api/speak`, paired)).json()).toEqual({ available: false })
    expect((await fetch(`${at}/api/speak`, { method: 'POST', headers: paired.headers, body: '{}' })).status).toBe(503)
  })
})
