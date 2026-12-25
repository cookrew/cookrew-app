// WHAT THE OWNER'S WINDOW HAD AND EVERY OTHER DEVICE WENT WITHOUT (owner 2026-12-25: the same
// machine is the same from every device). Each of these was answered one way on the window's
// channel and another, or not at all, on the route a phone, the console and another machine
// ask. Driven through the real `handle`, as the listeners run it.
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createOwnerDoor, OWNER_DOOR_SCHEME } from '../src/main/owner-door'
import { createPromptImageReader } from '../src/main/prompt-image'
import { createAdmittedDeviceStore } from '../src/main/admitted-devices'
import { withSecretActivity, type SecretChange } from '../src/main/secret-activity'
import { createSecretsStore, SECRET_NAME_RULE, SECRET_NEEDS_VALUE } from '../src/main/secrets-store'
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

describe('the board’s search in agents’ turns', () => {
  it('is asked of the machine by every door of the owner’s, with its limit bounded', async () => {
    const asked: Array<{ query: string; limit: number }> = []
    const hits = [{ terminalId: 't1', turnIndex: 3, title: 'Fix the door', snippet: '…the door was left open…' }]
    const server = machine({
      searchTurns: (query: string, limit: number) => {
        asked.push({ query, limit })
        return hits
      }
    } as Partial<MobileServerDeps>)
    const byDoor = await createOwnerDoor(server).handle(new Request(`${AT}/api/turns/search?q=the%20door&limit=100`))
    expect(await byDoor.json()).toEqual({ turns: hits })
    const at = await listening(server)
    expect(await (await fetch(`${at}/api/turns/search?q=door`, paired)).json()).toEqual({ turns: hits })
    await fetch(`${at}/api/turns/search?q=door&limit=100000`, paired)
    expect(asked).toEqual([
      { query: 'the door', limit: 100 },
      { query: 'door', limit: 50 },
      { query: 'door', limit: 200 }
    ])
  })

  it('is the owner’s: the read-only wall reads no agent’s words', async () => {
    const at = await listening(machine({ searchTurns: () => [{ terminalId: 't1' }] } as Partial<MobileServerDeps>))
    const wall = await fetch(`${at}/api/turns/search?q=door`, { headers: { authorization: 'Bearer the-read-only-wall-token-abcdefg' } })
    expect(wall.status).toBe(403)
    expect(await wall.text()).not.toContain('t1')
  })
})

describe('the terminals’ login', () => {
  const session = { stale: true, serverPid: 41, serverStartedAt: 1, loginAt: 2, recovery: 'waiting', busy: 1 }

  it('is said to every device, and its restart is every door’s of the owner', async () => {
    let restarts = 0
    const server = machine({
      terminalSession: async () => session,
      terminalRestart: async () => {
        restarts += 1
        return { ...session, recovery: 'restarting' }
      }
    } as Partial<MobileServerDeps>)
    const at = await listening(server)
    expect(await (await fetch(`${at}/api/terminal-session`, paired)).json()).toEqual(session)
    const byPhone = await fetch(`${at}/api/terminal-session/restart`, { method: 'POST', headers: paired.headers })
    expect(await byPhone.json()).toMatchObject({ recovery: 'restarting' })
    const byDoor = await createOwnerDoor(server).handle(new Request(`${AT}/api/terminal-session/restart`, { method: 'POST' }))
    expect(await byDoor.json()).toMatchObject({ recovery: 'restarting' })
    expect(restarts).toBe(2)
  })

  it('no token restarts nothing', async () => {
    let restarts = 0
    const at = await listening(machine({ terminalRestart: async () => { restarts += 1; return session } } as Partial<MobileServerDeps>))
    expect((await fetch(`${at}/api/terminal-session/restart`, { method: 'POST' })).status).toBe(401)
    expect(restarts).toBe(0)
  })
})

describe('the sealed slots', () => {
  const world = () => {
    const store = createSecretsStore({ baseDir: temp.base })
    const told: SecretChange[] = []
    const record = (change: SecretChange): void => void told.push(change)
    const server = machine({
      secrets: withSecretActivity(store, 'Phone', record),
      secretsHere: withSecretActivity(store, 'This Mac', record)
    } as Partial<MobileServerDeps>)
    return { store, told, server }
  }
  const seal = (value: unknown): RequestInit => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value, served: true }) })

  it('are one store behind every door, and a seal is told as made where it was made', async () => {
    const { store, told, server } = world()
    const at = await listening(server)
    const byPhone = await fetch(`${at}/api/secrets/phone-key`, { ...seal('v1'), headers: { ...paired.headers, 'content-type': 'application/json' } })
    expect(await byPhone.json()).toMatchObject({ name: 'phone-key', served: true })
    const door = createOwnerDoor(server)
    const byWindow = await door.handle(new Request(`${AT}/api/secrets/window-key`, seal('v2')))
    expect(await byWindow.json()).toMatchObject({ name: 'window-key', served: true })
    expect(told).toEqual([
      { type: 'secret.sealed', name: 'phone-key', source: 'Phone' },
      { type: 'secret.sealed', name: 'window-key', source: 'This Mac' }
    ])
    // The same list by either door, and never a value.
    const listed = await (await fetch(`${at}/api/secrets`, paired)).json()
    expect(await (await door.handle(new Request(`${AT}/api/secrets`))).json()).toEqual(listed)
    expect(listed.map((row: { name: string }) => row.name).sort()).toEqual(['phone-key', 'window-key'])
    expect(JSON.stringify(listed)).not.toContain('v1')
    expect(store.read('window-key')?.value).toBe('v2')
  })

  it('refuse in the store’s own words, whichever door asked', async () => {
    const { server, told } = world()
    const at = await listening(server)
    const door = createOwnerDoor(server)
    for (const ask of [
      (path: string, init: RequestInit) => fetch(`${at}${path}`, { ...init, headers: { ...paired.headers, 'content-type': 'application/json' } }),
      (path: string, init: RequestInit) => door.handle(new Request(`${AT}${path}`, init))
    ]) {
      const badName = await ask('/api/secrets/Not%20A%20Name', seal('v'))
      expect(badName.status).toBe(400)
      expect(await badName.json()).toEqual({ error: SECRET_NAME_RULE })
      const noValue = await ask('/api/secrets/a-key', seal(''))
      expect(noValue.status).toBe(400)
      expect(await noValue.json()).toEqual({ error: SECRET_NEEDS_VALUE })
    }
    expect(told).toEqual([])
  })

  it('are the owner’s: no token seals nothing and lists nothing', async () => {
    const { server, told } = world()
    const at = await listening(server)
    expect((await fetch(`${at}/api/secrets/a-key`, seal('v'))).status).toBe(401)
    expect((await fetch(`${at}/api/secrets`)).status).toBe(401)
    expect(told).toEqual([])
  })
})

describe('a prompt’s picture', () => {
  // The smallest PNG there is: one transparent pixel.
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  const world = () => {
    const attachments = path.join(temp.base, 'attachments')
    mkdirSync(attachments, { recursive: true })
    const attached = path.join(attachments, 'shot.png')
    const elsewhere = path.join(temp.base, 'on-the-desk.png')
    writeFileSync(attached, PNG)
    writeFileSync(elsewhere, PNG)
    const server = machine({
      promptImage: createPromptImageReader({ chainFiles: async () => [], attachmentsDir: attachments, thumbnail: async () => null })
    } as Partial<MobileServerDeps>)
    return { server, attached, elsewhere }
  }
  const at = (file: string) => `/api/image?path=${encodeURIComponent(file)}`

  it('in the attach store is read by every door, the same bytes', async () => {
    const { server, attached } = world()
    const origin = await listening(server)
    const byPhone = await fetch(`${origin}${at(attached)}`, paired)
    expect(byPhone.status).toBe(200)
    expect(byPhone.headers.get('content-type')).toBe('image/png')
    const byWindow = await createOwnerDoor(server).handle(new Request(`${AT}${at(attached)}`))
    expect(byWindow.status).toBe(200)
    expect(Buffer.from(await byWindow.arrayBuffer())).toEqual(Buffer.from(await byPhone.arrayBuffer()))
  })

  it('anywhere else on the machine is the owner’s own window’s alone, as its channel read it', async () => {
    const { server, elsewhere } = world()
    const origin = await listening(server)
    const byWindow = await createOwnerDoor(server).handle(new Request(`${AT}${at(elsewhere)}`))
    expect(byWindow.status).toBe(200)
    expect(Buffer.from(await byWindow.arrayBuffer())).toEqual(PNG)
    // A paired phone, and this machine's own page off the listener: neither reads outside the attach store.
    const byPhone = await fetch(`${origin}${at(elsewhere)}`, paired)
    expect(byPhone.status).toBe(404)
    expect(await byPhone.json()).toEqual({ error: 'No such picture' })
    const claimed = await fetch(`${origin}${at(elsewhere)}`, { headers: { ...paired.headers, 'x-cookrew-owner-door': '1' } })
    expect(claimed.status).toBe(404)
  })

  it('is none for a path that is no picture, or is not absolute, by either door', async () => {
    const { server, attached } = world()
    const origin = await listening(server)
    const door = createOwnerDoor(server)
    for (const file of [`${attached}.txt`, 'shot.png', path.join(temp.base, 'nothing-here.png')]) {
      expect((await fetch(`${origin}${at(file)}`, paired)).status).toBe(404)
      expect((await door.handle(new Request(`${AT}${at(file)}`))).status).toBe(404)
    }
  })
})
