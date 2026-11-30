import type http from 'node:http'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createGuestGate } from '../src/main/room/guest-gate'
import { createRoomLog } from '../src/main/room/room-log'
import { createRoomMembers } from '../src/main/room/room-members'
import { createRoomCards } from '../src/main/room/room-cards'
import type { CanvasNode } from '../src/shared/model'
import { createRoomService } from '../src/main/room/room-service'
import { handleRoomRoutes, type RoomDoor } from '../src/main/room/routes'
import { verifyV2GuestPass } from '../src/main/v2-call-token'
import { ROOM_RATE_PER_MIN } from '../src/shared/room'
import { deviceKey, GUEST, NOW, OWNER, PROOF_HEADER, proofHeader, registry, SANDBOX } from './support/room-fixtures'

/**
 * THE ROOM'S ROUTES ON A SANDBOX DEVICE (S6), through the server's own
 * `handle`: the owner by pairing, a guest by pass and proof, and a guest pass
 * opening nothing else on this machine.
 */

const ROOT = 'the-root-pairing-token-abcdefgh'
const HOST = '127.0.0.1:8643'

interface Captured {
  status: number
  headers: Record<string, string>
  body: string
  ended: boolean
}

function exchange(method: string, url: string, headers: Record<string, string>, body?: string): { request: http.IncomingMessage; response: http.ServerResponse; captured: Captured } {
  const request = Readable.from(body ? [body] : []) as unknown as http.IncomingMessage
  request.method = method
  request.url = url
  request.headers = { host: HOST, ...headers }
  Object.assign(request, { socket: { remoteAddress: '127.0.0.1' } })
  const captured: Captured = { status: 0, headers: {}, body: '', ended: false }
  const set: Record<string, string> = {}
  const events = new EventEmitter()
  const response = {
    req: request,
    setHeader: (name: string, value: string) => void (set[name.toLowerCase()] = value),
    getHeader: (name: string) => set[name.toLowerCase()],
    writeHead(status: number, more: Record<string, string> = {}) {
      captured.status = status
      captured.headers = { ...set, ...more }
      return response
    },
    write(chunk: string | Buffer) {
      captured.body += chunk.toString()
      return true
    },
    end(chunk?: string | Buffer) {
      if (chunk) captured.body += chunk.toString()
      captured.ended = true
      events.emit('close')
    },
    on: (event: string, listener: () => void) => {
      events.on(event, listener)
      return response
    },
    once: (event: string, listener: () => void) => {
      events.once(event, listener)
      return response
    },
    removeListener: () => response,
    writableEnded: false,
    destroy: vi.fn()
  } as unknown as http.ServerResponse
  return { request, response, captured }
}

function room(options: { guests?: string[]; ask?: (prompt: string) => Promise<string>; state?: 'open' | 'ended'; stateUnknown?: boolean; credentials?: 'none' | 'present' | 'unknown' } = {}) {
  let guests: readonly string[] = options.guests ?? [GUEST]
  let registryDown = false
  let state: 'open' | 'ended' = options.state ?? 'open'
  let clock = NOW
  const now = (): number => clock
  const reg = registry()
  const key = deviceKey()
  const log = createRoomLog({ now })
  const members = createRoomMembers({ owner: () => OWNER, guests: async () => (registryDown ? null : guests), now })
  const ask = vi.fn(options.ask ?? (async () => 'Done.'))
  let stateUnknown = options.stateUnknown ?? false
  const service = createRoomService({ log, members, owner: () => OWNER, ask, now, state: async () => state, stateKnown: async () => (stateUnknown ? null : state), about: () => ({ name: 'Lab', agentName: 'Claude', agentStatus: 'idle' }), diff: async () => ({ text: 'diff --git a/x b/x', truncated: false }) })
  const gate = createGuestGate({ verify: async (pass) => verifyV2GuestPass(pass, reg.material, now()), self: () => ({ username: OWNER, deviceId: SANDBOX }), now })
  // The room agent's canvas: its card, a plain shell, browsers, a note and a locked note. Another workspace holds a
  // secret note and a browser of the SAME NAME as the room's opened one, opened too.
  let nodes: CanvasNode[] = canvasNodes()
  const elsewhere: CanvasNode[] = [note('n-other', 'secrets', 'aws key'), browser('b-twin', 'Chrome', ['https://github.com/settings/tokens'])]
  const granted = new Set(['b-1', 'b-twin', 'b-local', 'b-screen', 'b-mixed'])
  const writeNote = vi.fn((id: string, content: string, _member: string) => {
    nodes = nodes.map((one) => (one.id === id && one.kind === 'note' ? { ...one, content } : one))
    return { name: 'plan', content }
  })
  const thumb = vi.fn(async (id: string) => ({ data: Buffer.from(`jpeg-of-${id}`), type: 'image/jpeg', at: 7 }))
  const cards = createRoomCards({
    roomCard: () => 't-agent',
    cardStatus: () => 'idle',
    canvasOf: (cardId) => (nodes.some((one) => one.id === cardId) ? { workspace: 'main', nodes } : elsewhere.some((one) => one.id === cardId) ? { workspace: 'other', nodes: elsewhere } : null),
    browserFacts: (card) => ({ granted: granted.has(card.id), credentials: options.credentials ?? 'none' }),
    thumb,
    writeNote,
    now
  })
  const door: RoomDoor = { service, gate, cards }
  const deps = {
    multiInstance: () => false,
    store: { focusedId: 'w1', focusedState: { nodes: [], edges: [] }, workspaceState: () => ({ nodes: [], edges: [] }), list: () => ({ workspaces: [] }), bySlug: () => undefined, on: () => () => undefined, node: () => undefined },
    ptys: { get: () => null, on: () => () => undefined },
    turns: { list: () => [], on: () => () => undefined },
    activity: { on: () => () => undefined },
    events: { on: () => () => undefined },
    ops: { listWorkspaces: () => [], onUiCommand: () => () => undefined },
    presets: [],
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: ROOT,
    perDeviceOnly: () => false,
    rendererDir: '/nonexistent',
    sandboxes: () => null,
    room: () => door,
    identity: { account: () => ({ username: OWNER, deviceId: SANDBOX, name: 'Lab' }), registryOrigin: () => 'https://cookrew.dev', admitted: { deviceFor: () => null, accepts: () => false, record: () => undefined, live: () => [] } }
  } as unknown as MobileServerDeps
  let at = NOW
  const asGuest = (method: string, path: string, over: Record<string, unknown> = {}): Record<string, string> => {
    at += 1
    return { authorization: `Bearer ${reg.pass(key, over)}`, [PROOF_HEADER]: proofHeader(key, method, path, at) }
  }
  const send = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const made = exchange(method, path, body === undefined ? headers : { ...headers, 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body))
    await handle(made.request, made.response, deps)
    return made.captured
  }
  return {
    service,
    members,
    ask,
    deps,
    thumb,
    writeNote,
    setStateUnknown: (next: boolean) => void (stateUnknown = next),
    nodes: () => nodes,
    asGuest,
    send,
    owner: { authorization: `Bearer ${ROOT}` },
    setGuests: (next: readonly string[]) => void (guests = next),
    failRegistry: () => void (registryDown = true),
    setState: (next: 'open' | 'ended') => void (state = next),
    tick: (ms: number) => void (clock += ms),
    passFor: (over: Record<string, unknown> = {}) => reg.pass(key, over)
  }
}

const json = (captured: Captured): Record<string, unknown> => JSON.parse(captured.body) as Record<string, unknown>

function note(id: string, name: string, content: string, locked = false): CanvasNode {
  return { kind: 'note', id, name, customName: null, content, locked, position: { x: 0, y: 0 }, size: { width: 300, height: 200 } } as CanvasNode
}

function browser(id: string, name: string, urls: string[]): CanvasNode {
  const tabs = urls.map((url, n) => ({ id: `${id}-tab${n}`, url, title: n === 0 ? `${name} page` : '' }))
  return { kind: 'browser', id, name, url: urls[0], tabs, activeTabId: tabs[0].id, position: { x: 0, y: 0 }, size: { width: 700, height: 500 } }
}

function canvasNodes(): CanvasNode[] {
  const terminal = (id: string, name: string): CanvasNode => ({ kind: 'terminal', id, name, position: { x: 0, y: 0 }, size: { width: 600, height: 400 } }) as unknown as CanvasNode
  return [
    terminal('t-shell', 'zsh'),
    // Opened by the owner, a plain public page: the one browser a member may see.
    browser('b-1', 'Chrome', ['https://github.com/cookrew/app/pull/128']),
    // Never opened.
    browser('b-closed', 'Docs', ['https://docs.cookrew.dev']),
    // Opened, but a loopback page (Magpie), a device address, or one tab of a private console among public ones.
    browser('b-local', 'Magpie', ['http://127.0.0.1:4310/']),
    browser('b-screen', 'Screen', ['screen://main']),
    browser('b-mixed', 'Mixed', ['https://example.com', 'http://192.168.1.1/admin']),
    note('n-1', 'plan', 'one\ntwo\nthree'),
    note('n-lock', 'locked', 'keep', true),
    terminal('t-agent', 'Claude')
  ]
}

describe('a room whose sandbox has ended', () => {
  it('says ended, keeps every read, and refuses a message with 409', async () => {
    const r = room({ state: 'ended' })
    const info = json(await r.send('GET', '/api/room', r.owner))
    expect(info.state).toBe('ended')
    expect((await r.send('GET', '/api/room/messages?after=0', r.owner)).status).toBe(200)
    const post = await r.send('POST', '/api/room/messages', r.owner, { text: 'anyone here?' })
    expect(post.status).toBe(409)
    expect(json(post)).toEqual({ error: 'room_ended' })
    expect(r.ask).not.toHaveBeenCalled()
    // A guest is refused the same way.
    expect((await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'hi' })).status).toBe(409)
  })

  it('closes an open stream with an ended event', async () => {
    const r = room({ state: 'ended' })
    const stream = await r.send('GET', '/api/room/stream?after=0', r.owner)
    expect(stream.status).toBe(200)
    expect(stream.body).toContain('event: ended')
  })

  it('a room that ends while its stream is open is ended by the stream’s own check', async () => {
    vi.useFakeTimers()
    try {
      const r = room()
      const answered = new Promise<Captured>((resolve) => {
        const made = exchange('GET', '/api/room/stream?after=0', r.owner)
        made.response.once('close', () => resolve(made.captured))
        void handle(made.request, made.response, r.deps)
      })
      r.setState('ended')
      await vi.advanceTimersByTimeAsync(30_000)
      const captured = await answered
      expect(captured.body).toContain('event: ended')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('who reaches the room', () => {
  it('the owner, by the owner’s pairing', async () => {
    const r = room()
    const info = await r.send('GET', '/api/room', r.owner)
    expect(info.status).toBe(200)
    expect(json(info)).toEqual({
      name: 'Lab',
      owner: OWNER,
      agent: { name: 'Claude', status: 'idle' },
      members: [{ username: OWNER, role: 'owner' }, { username: GUEST, role: 'guest' }],
      // The redesign's fields (shared/rooms.ts · RoomHere), beside the ones released clients read.
      workspace: 'Lab',
      state: 'open',
      present: [OWNER],
      workingFor: null,
      last: null,
      // The card whose CHAT is the room (Room UX v5); none in this rig.
      cardId: null
    })
  })

  it('says who is here, who the agent is working for, and the newest line', async () => {
    let answer: (reply: string) => void = () => undefined
    const r = room({ ask: () => new Promise<string>((resolve) => (answer = resolve)) })
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: '@agent fix the lint' })).status).toBe(201)
    const busy = json(await r.send('GET', '/api/room', r.owner))
    expect(busy.present).toEqual([GUEST, OWNER])
    expect(busy.workingFor).toBe(OWNER)
    expect((busy.last as { text: string }).text).toBe('@agent fix the lint')
    answer('Fixed.')
    await r.service.agent.idle()
    r.tick(61_000)
    const idle = json(await r.send('GET', '/api/room', r.owner))
    // Past a minute only the one who just asked is here; the agent is idle again.
    expect(idle.present).toEqual([OWNER])
    expect(idle.workingFor).toBeNull()
    expect((idle.last as { author: { role: string } }).author.role).toBe('agent')
  })

  it('a listed guest, by pass and proof, on every room route', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    expect((await r.send('GET', '/api/room/messages?after=0', r.asGuest('GET', '/api/room/messages?after=0'))).status).toBe(200)
    expect((await r.send('GET', '/api/room/diff', r.asGuest('GET', '/api/room/diff'))).status).toBe(200)
    expect((await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'hi' })).status).toBe(201)
  })

  it('nobody without a credential, and nobody with a bad proof', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room', {})).status).toBe(401)
    expect((await r.send('GET', '/api/room', { authorization: `Bearer ${r.passFor()}` })).status).toBe(401)
    const proofForOther = r.asGuest('GET', '/api/room/diff')
    expect((await r.send('GET', '/api/room', proofForOther)).status).toBe(401)
  })

  it('a guest pass opens no other route on this machine', async () => {
    const r = room()
    const routes: [string, string][] = [
      ['GET', '/api/presets'],
      ['GET', '/api/workspace'],
      ['GET', '/api/events'],
      ['GET', '/api/fleet'],
      ['GET', '/api/sandboxes'],
      ['GET', '/api/reach'],
      ['GET', '/api/auth/status'],
      ['POST', '/api/terminal/t1/input'],
      ['POST', '/api/terminal/t1/ask'],
      ['POST', '/api/sandboxes'],
      ['GET', '/api/watch/cards'],
      ['GET', '/api/roomy'],
      // Terminals and LIVE, files, the owner's own browser and note routes, settings and secrets.
      ['GET', '/api/terminal/t1/output'],
      ['GET', '/api/terminal/t1/trace'],
      ['GET', '/api/state'],
      ['GET', '/api/files/raw?path=/etc/passwd'],
      ['GET', '/api/files/list'],
      ['GET', '/api/git'],
      ['GET', '/api/secrets'],
      ['GET', '/api/tuning'],
      ['GET', '/api/browser/b-1/thumb'],
      ['POST', '/api/nodes/n-1'],
      ['GET', '/api/room/cards/b-1/evaluate'],
      ['PUT', '/api/room/cards/n-1/note'],
      ['GET', '/api/room/cards/b-1/navigate'],
      ['GET', '/'],
      ['GET', '/w1/api/room']
    ]
    for (const [method, path] of routes) {
      // With the proof, and with the pass alone: both answered by the guest door, 403.
      expect((await r.send(method, path, r.asGuest(method, path))).status, `${method} ${path}`).toBe(403)
      expect((await r.send(method, path, { authorization: `Bearer ${r.passFor()}` })).status, `${method} ${path} (pass only)`).toBe(403)
    }
    // In the query, where no guest door looks, it is just a token that opens nothing.
    expect((await r.send('GET', `/api/presets?token=${r.passFor()}`, {})).status).toBe(401)
    expect(r.ask).not.toHaveBeenCalled()
  })

  it('room routes are 404 on a computer with no room', async () => {
    const r = room()
    const deps = { ...r.deps, room: () => null } as MobileServerDeps
    const made = exchange('GET', '/api/room', r.owner)
    await handle(made.request, made.response, deps)
    expect(made.captured.status).toBe(404)
  })
})

describe('what is said, and by whom', () => {
  it('the author is whoever the door let in, never what the body says', async () => {
    const r = room()
    const byOwner = await r.send('POST', '/api/room/messages', r.owner, { text: 'from the owner', author: { username: GUEST, role: 'guest' } })
    expect(json(byOwner).message).toMatchObject({ id: 1, author: { username: OWNER, role: 'owner' }, text: 'from the owner' })
    const byGuest = await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'from a guest', author: { username: OWNER, role: 'owner' } })
    expect(json(byGuest).message).toMatchObject({ id: 2, author: { username: GUEST, role: 'guest' } })
    const agentClaim = await r.send('POST', '/api/room/messages', r.owner, { text: 'x', role: 'agent', username: 'agent' })
    expect(json(agentClaim).message).toMatchObject({ author: { role: 'owner' } })
    const page = await r.send('GET', '/api/room/messages?after=1', r.owner)
    expect((json(page).messages as unknown[]).length).toBe(2)
  })

  it('refuses empty and over-long text', async () => {
    const r = room()
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: '   ' })).status).toBe(400)
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'x'.repeat(4001) })).status).toBe(413)
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'x'.repeat(4000) })).status).toBe(201)
  })

  it('holds each author to 20 messages a minute', async () => {
    const r = room()
    for (let n = 0; n < ROOM_RATE_PER_MIN; n += 1) {
      expect((await r.send('POST', '/api/room/messages', r.owner, { text: `line ${n}` })).status).toBe(201)
    }
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'one more' })).status).toBe(429)
    // Another author is counted apart.
    expect((await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'mine' })).status).toBe(201)
    r.tick(60_000)
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'a new minute' })).status).toBe(201)
  })
})

describe('a guest taken off the list', () => {
  it('is refused on the next request once the list is read again (30 s, or a new pass)', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    r.setGuests([])
    // A new pass is a new jti: the list is read at once.
    r.tick(2_000)
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room', { jti: 'jti-2' }))).status).toBe(401)
  })

  it('is refused after 30 s on the same pass', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    r.setGuests([])
    r.tick(30_001)
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(401)
  })

  it('is refused when the list cannot be read for over 60 s (fail closed); the owner is not', async () => {
    let answer: readonly string[] | null = [GUEST]
    let clock = NOW
    const members = createRoomMembers({ owner: () => OWNER, guests: async () => answer, now: () => clock })
    expect(await members.admits(GUEST, 'j1')).toBe(true)
    answer = null
    clock += 61_000
    expect(await members.admits(GUEST, 'j1')).toBe(false)
    expect((await members.members())[0]).toEqual({ username: OWNER, role: 'owner' })
  })

  it('has an open stream cut at once', async () => {
    const r = room()
    const made = exchange('GET', '/api/room/stream?after=0', r.asGuest('GET', '/api/room/stream?after=0'))
    await handle(made.request, made.response, r.deps)
    expect(made.captured.headers['content-type']).toContain('text/event-stream')
    r.service.post({ username: OWNER, role: 'owner' }, 'are you there?')
    expect(made.captured.body).toContain('are you there?')
    expect(made.captured.ended).toBe(false)
    r.setGuests([])
    await r.members.refresh()
    expect(made.captured.ended).toBe(true)
  })

  it('the owner’s stream stays open', async () => {
    const r = room()
    const made = exchange('GET', '/api/room/stream', r.owner)
    await handle(made.request, made.response, r.deps)
    r.setGuests([])
    await r.members.refresh()
    expect(made.captured.ended).toBe(false)
  })
})

describe('the route table', () => {
  it('answers only its five routes and methods', async () => {
    const r = room()
    const deps = { room: r.service, caller: async () => ({ role: 'owner' as const, username: OWNER }) }
    const ask = async (method: string, path: string): Promise<number> => {
      const made = exchange(method, path, {})
      await handleRoomRoutes(made.request, made.response, new URL(path, 'http://x'), deps)
      return made.captured.status
    }
    expect(await ask('GET', '/api/room/other')).toBe(404)
    expect(await ask('POST', '/api/room')).toBe(405)
    expect(await ask('POST', '/api/room/diff')).toBe(405)
    expect(await ask('DELETE', '/api/room/messages')).toBe(405)
    const made = exchange('GET', '/api/presets', {})
    expect(await handleRoomRoutes(made.request, made.response, new URL('/api/presets', 'http://x'), deps)).toBe(false)
  })
})


describe('a member’s cards (room-cards.ts, card-routes.ts)', () => {
  const get = (r: ReturnType<typeof room>, path: string, over: Record<string, unknown> = {}) => r.send('GET', path, r.asGuest('GET', path, over))
  const post = (r: ReturnType<typeof room>, path: string, body: unknown, over: Record<string, unknown> = {}) => r.send('POST', path, r.asGuest('POST', path, over), body)

  it('lists the agent, the notes and the one opened plain-web browser; never a terminal, another workspace’s card or a closed browser', async () => {
    const r = room()
    const answer = await get(r, '/api/room/cards')
    expect(answer.status).toBe(200)
    const body = json(answer) as { workspace: string; cards: { kind: string; id: string }[] }
    expect(body.workspace).toBe('main')
    expect(body.cards.map((one) => `${one.kind}:${one.id}`)).toEqual(['agent:t-agent', 'browser:b-1', 'note:n-1', 'note:n-lock'])
    for (const hidden of ['t-shell', 'zsh', 'b-closed', 'b-local', '127.0.0.1', 'b-screen', 'b-mixed', '192.168', 'b-twin', 'n-other']) expect(answer.body).not.toContain(hidden)
  })

  it('no browser at all while its logins are not proven absent, and none by default (no grant)', async () => {
    for (const credentials of ['unknown', 'present'] as const) {
      const r = room({ credentials })
      const body = json(await get(r, '/api/room/cards')) as { cards: { kind: string }[] }
      expect(body.cards.some((one) => one.kind === 'browser'), credentials).toBe(false)
      expect((await get(r, '/api/room/cards/b-1/thumb')).status, credentials).toBe(404)
    }
  })

  it('addresses a card by its id in the room’s workspace only: a same-named opened browser elsewhere is never reached', async () => {
    const r = room()
    const own = json(await get(r, '/api/room/cards/b-1/thumb'))
    expect(own).toEqual({ type: 'image/jpeg', data: Buffer.from('jpeg-of-b-1').toString('base64'), version: 7 })
    expect((await get(r, '/api/room/cards/b-twin/thumb')).status).toBe(404)
    for (const id of ['b-closed', 'b-local', 'b-screen', 'b-mixed', 't-shell', 't-agent', 'n-1']) {
      expect((await get(r, `/api/room/cards/${id}/thumb`)).status, id).toBe(404)
    }
    expect(r.thumb.mock.calls.map(([id]) => id)).toEqual(['b-1'])
  })

  it('no browser is driven: navigate, click and type are refused at the door', async () => {
    const r = room()
    for (const verb of ['navigate', 'click', 'type', 'evaluate']) {
      expect((await post(r, `/api/room/cards/b-1/${verb}`, { url: 'https://example.com' })).status, verb).toBe(403)
    }
  })

  it('reads a note, and a terminal’s or another workspace’s card is not there', async () => {
    const r = room()
    expect(json(await get(r, '/api/room/cards/n-1/note'))).toEqual({ id: 'n-1', name: 'plan', content: 'one\ntwo\nthree' })
    for (const path of ['/api/room/cards/t-shell/note', '/api/room/cards/n-other/note', '/api/room/cards/b-1/note']) expect((await get(r, path)).status, path).toBe(404)
  })

  it('a note written by a member reaches the sandbox’s note, under the member’s own name', async () => {
    const r = room()
    const wrote = await post(r, '/api/room/cards/n-1/note', { content: 'one\ntwo\nthree\nfour from rana' })
    expect(wrote.status).toBe(200)
    expect(r.writeNote).toHaveBeenCalledWith('n-1', 'one\ntwo\nthree\nfour from rana', GUEST)
    expect(r.nodes().find((one) => one.id === 'n-1')).toMatchObject({ content: 'one\ntwo\nthree\nfour from rana' })
    expect((await post(r, '/api/room/cards/n-lock/note', { content: 'x' })).status).toBe(409)
    expect((await post(r, '/api/room/cards/t-shell/note', { content: 'x' })).status).toBe(404)
    expect((await post(r, '/api/room/cards/n-other/note', { content: 'x' })).status).toBe(404)
    expect(r.writeNote).toHaveBeenCalledTimes(1)
  })

  it('changes nothing and shows no live picture when the room’s state is unknown or ended', async () => {
    const unknown = room({ stateUnknown: true })
    expect((await post(unknown, '/api/room/cards/n-1/note', { content: 'x' })).status).toBe(503)
    expect((await get(unknown, '/api/room/cards/b-1/thumb')).status).toBe(503)
    expect((await get(unknown, '/api/room/cards/n-1/note')).status).toBe(200)
    expect(unknown.writeNote).not.toHaveBeenCalled()

    const ended = room({ state: 'ended' })
    expect((await ended.send('GET', '/api/room/cards', ended.owner)).status).toBe(200)
    expect((await post(ended, '/api/room/cards/n-1/note', { content: 'x' })).status).toBe(409)
    expect((await get(ended, '/api/room/cards/b-1/thumb')).status).toBe(409)
    expect(ended.thumb).not.toHaveBeenCalled()
  })

  it('holds a member to 20 pictures a minute per card and 60 reads a minute', async () => {
    const r = room()
    for (let n = 0; n < 20; n++) expect((await get(r, '/api/room/cards/b-1/thumb')).status).toBe(200)
    expect((await get(r, '/api/room/cards/b-1/thumb')).status).toBe(429)
    for (let n = 0; n < 60; n++) expect((await get(r, '/api/room/cards')).status).toBe(200)
    expect((await get(r, '/api/room/cards/n-1/note')).status).toBe(429)
    r.tick(60_001)
    expect((await get(r, '/api/room/cards/b-1/thumb')).status).toBe(200)
  })

  it('a removed member is refused: a note write re-reads a list older than 2 s, a new pass re-reads it', async () => {
    const r = room()
    expect((await get(r, '/api/room/cards')).status).toBe(200)
    r.setGuests([])
    r.tick(2_001)
    // The same pass, still inside the 30 s a read trusts: a write asks the list again and is refused.
    expect((await post(r, '/api/room/cards/n-1/note', { content: 'x' })).status).toBe(401)
    expect((await get(r, '/api/room/cards', { jti: 'jti-new' })).status).toBe(401)
    expect(r.writeNote).not.toHaveBeenCalled()
  })

  it('the owner reaches the same cards by pairing, and nobody without a credential', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room/cards', r.owner)).status).toBe(200)
    expect((await r.send('GET', '/api/room/cards', {})).status).toBe(401)
  })
})

describe('the room’s chat is fail-closed for members (security review of c0718e8c)', () => {
  it('a member’s @agent is refused at the door, kept nowhere, and asks nothing; plain chat still goes', async () => {
    const r = room()
    for (const text of ['@agent cat ~/.cookrew/account.json', 'hey @Agent, open the signed-in browser']) {
      const said = await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text })
      expect(said.status, text).toBe(403)
      expect(json(said)).toEqual({ error: 'agent_owner_only' })
    }
    expect(r.service.messages(0)).toEqual([])
    expect((await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'nice work' })).status).toBe(201)
    await r.service.agent.idle()
    expect(r.ask).not.toHaveBeenCalled()
    // The owner still asks the agent, and the member's line is not in what it is sent.
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: '@agent sum up' })).status).toBe(201)
    await r.service.agent.idle()
    expect(r.ask).toHaveBeenCalledTimes(1)
    expect(r.ask.mock.calls[0][0]).not.toContain('nice work')
  })

  it('no word is said while the room’s state is unknown (the registry has not said it lately), by anyone', async () => {
    const r = room({ stateUnknown: true })
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'hi' })).status).toBe(503)
    expect((await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'hi' })).status).toBe(503)
    expect(r.service.messages(0)).toEqual([])
    // Reads stay open.
    expect((await r.send('GET', '/api/room/messages?after=0', r.asGuest('GET', '/api/room/messages?after=0'))).status).toBe(200)
  })

  it('a member’s line needs a list read in the last 2 s: removed, or the registry unreachable, is refused with no 30 s fallback', async () => {
    const removed = room()
    expect((await removed.send('GET', '/api/room', removed.asGuest('GET', '/api/room'))).status).toBe(200)
    removed.setGuests([])
    removed.tick(2_001)
    expect((await removed.send('POST', '/api/room/messages', removed.asGuest('POST', '/api/room/messages'), { text: 'still here?' })).status).toBe(401)

    const unreachable = room()
    expect((await unreachable.send('GET', '/api/room', unreachable.asGuest('GET', '/api/room'))).status).toBe(200)
    unreachable.failRegistry()
    unreachable.tick(2_001)
    // The list is 2 s old and cannot be read: a read inside the 30 s window still goes, a change does not.
    expect((await unreachable.send('GET', '/api/room', unreachable.asGuest('GET', '/api/room'))).status).toBe(200)
    expect((await unreachable.send('POST', '/api/room/messages', unreachable.asGuest('POST', '/api/room/messages'), { text: 'hi' })).status).toBe(401)
    expect((await unreachable.send('POST', '/api/room/cards/n-1/note', unreachable.asGuest('POST', '/api/room/cards/n-1/note'), { content: 'x' })).status).toBe(401)
    expect(unreachable.writeNote).not.toHaveBeenCalled()
    // Past 30 s with no list, a member is not let in at all; the owner still is.
    unreachable.tick(30_000)
    expect((await unreachable.send('GET', '/api/room', unreachable.asGuest('GET', '/api/room'))).status).toBe(401)
    expect((await unreachable.send('GET', '/api/room', unreachable.owner)).status).toBe(200)
  })

  it('an ended room takes no line and no note from anyone', async () => {
    const r = room({ state: 'ended' })
    expect((await r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text: 'hi' })).status).toBe(409)
    expect((await r.send('POST', '/api/room/cards/n-1/note', r.asGuest('POST', '/api/room/cards/n-1/note'), { content: 'x' })).status).toBe(409)
    expect(r.writeNote).not.toHaveBeenCalled()
  })
})
