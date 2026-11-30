import type http from 'node:http'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createGuestGate } from '../src/main/room/guest-gate'
import { createRoomLog } from '../src/main/room/room-log'
import { createRoomMembers } from '../src/main/room/room-members'
import { createRoomCards } from '../src/main/room/room-cards'
import { createRoomCollab, ROOM_COLLAB_ACK, type HostedVerdict } from '../src/main/room/room-collab'
import { notRunText } from '../src/main/room/room-agent'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CanvasNode } from '../src/shared/model'
import { createRoomService } from '../src/main/room/room-service'
import { handleGuestRequest, handleRoomRoutes, type RoomDoor } from '../src/main/room/routes'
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

function exchange(method: string, url: string, headers: Record<string, string>, body?: string | Readable): { request: http.IncomingMessage; response: http.ServerResponse; captured: Captured } {
  const request = (body instanceof Readable ? body : Readable.from(body ? [body] : [])) as unknown as http.IncomingMessage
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

type StateUnknown = 'missing' | 'unreachable'

function room(options: { guests?: string[]; ask?: (prompt: string) => Promise<string>; hosted?: HostedVerdict; state?: 'open' | 'ended'; stateUnknown?: StateUnknown; credentials?: 'none' | 'present' | 'unknown'; verify?: 'unreachable' } = {}) {
  let guests: readonly string[] = options.guests ?? [GUEST]
  let registryDown = false
  let state: 'open' | 'ended' = options.state ?? 'open'
  let clock = Date.now()
  const now = (): number => clock
  const reg = registry()
  const key = deviceKey()
  const log = createRoomLog({ now })
  const registryReads = vi.fn()
  const members = createRoomMembers({ owner: () => OWNER, guests: async () => (registryReads(), registryDown ? null : guests), now })
  const ask = vi.fn(options.ask ?? (async () => 'Done.'))
  let stateUnknown: StateUnknown | null = options.stateUnknown ?? null
  // Collaboration's consent on disk, and what the registry says of this sandbox (room-collab.ts).
  let hosted: HostedVerdict = options.hosted ?? 'verified'
  const collab = createRoomCollab({ file: path.join(mkdtempSync(path.join(tmpdir(), 'room-routes-collab-')), 'collab.json'), hosted: async () => hosted })
  const service = createRoomService({ log, members, owner: () => OWNER, ask, now, collab, state: async () => state, stateKnown: async (options) => (options?.refresh ? registryReads() : undefined, stateUnknown !== null ? { unknown: stateUnknown } : { state }), about: () => ({ name: 'Lab', agentName: 'Claude', agentStatus: 'idle' }), diff: async () => ({ text: 'diff --git a/x b/x', truncated: false }) })
  let keysDown = options.verify === 'unreachable'
  const gate = createGuestGate({ verify: async (pass) => (keysDown ? 'unreachable' : verifyV2GuestPass(pass, reg.material, now())), self: () => ({ username: OWNER, deviceId: SANDBOX }), now })
  // The room agent's canvas (workspace w-main): its card, a plain shell, browsers and notes. Another workspace
  // (w-other) holds its own agent, a note and a browser of the SAME NAME as the room's opened one, opened too.
  const nodes: CanvasNode[] = canvasNodes()
  const elsewhere: CanvasNode[] = [
    { kind: 'terminal', id: 't-other', name: 'Claude', position: { x: 0, y: 0 }, size: { width: 600, height: 400 } } as unknown as CanvasNode,
    note('n-other', 'roadmap', 'next quarter'),
    browser('b-twin', 'Chrome', ['https://github.com/settings/tokens'])
  ]
  // Browser grants name their workspace too: b-twin was opened in w-main, where it does not live.
  const grantedBrowsers = new Set(['w-main b-1', 'w-main b-twin', 'w-main b-local', 'w-main b-screen', 'w-main b-mixed'])
  // Note grants name the workspace they were given in: n-1 in w-main. n-other was opened only in w-main, which it is not in.
  let noteGrants = new Set(['w-main n-1', 'w-main n-lock', 'w-main n-secrets', 'w-main n-slot', 'w-main n-other'])
  let roomCard = 't-agent'
  const thumb = vi.fn(async (id: string) => ({ data: Buffer.from(`jpeg-of-${id}`), type: 'image/jpeg', at: 7 }))
  const cards = createRoomCards({
    roomCard: () => roomCard,
    cardStatus: () => 'idle',
    canvasOf: (cardId) =>
      nodes.some((one) => one.id === cardId)
        ? { workspaceId: 'w-main', workspace: 'main', nodes }
        : elsewhere.some((one) => one.id === cardId)
          ? { workspaceId: 'w-other', workspace: 'other', nodes: elsewhere }
          : null,
    browserFacts: (card, workspaceId) => ({ granted: grantedBrowsers.has(`${workspaceId} ${card.id}`), credentials: options.credentials ?? 'none' }),
    noteGranted: (one, workspaceId) => noteGrants.has(`${workspaceId} ${one.id}`),
    thumb,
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
  let at = clock
  const asGuest = (method: string, path: string, over: Record<string, unknown> = {}): Record<string, string> => {
    at += 1
    return { authorization: `Bearer ${reg.pass(key, { exp: clock + 600_000, ...over })}`, [PROOF_HEADER]: proofHeader(key, method, path, at) }
  }
  const send = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const made = exchange(method, path, body === undefined ? headers : { ...headers, 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body))
    await handle(made.request, made.response, deps)
    return made.captured
  }
  return {
    service,
    door,
    now,
    members,
    ask,
    deps,
    thumb,
    registryReads,
    setStateUnknown: (next: StateUnknown | null) => void (stateUnknown = next),
    setHosted: (next: HostedVerdict) => void (hosted = next),
    log,
    setKeysDown: (next: boolean) => void (keysDown = next),
    moveRoomTo: (card: string) => void (roomCard = card),
    setNoteGrants: (next: string[]) => void (noteGrants = new Set(next)),
    nodes: () => nodes,
    asGuest,
    send,
    owner: { authorization: `Bearer ${ROOT}` },
    setGuests: (next: readonly string[]) => void (guests = next),
    failRegistry: () => void (registryDown = true),
    restoreRegistry: () => void (registryDown = false),
    setState: (next: 'open' | 'ended') => void (state = next),
    tick: (ms: number) => void (clock += ms),
    passFor: (over: Record<string, unknown> = {}) => reg.pass(key, { exp: clock + 600_000, ...over })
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
    note('n-secrets', 'Secrets', '# Secrets'),
    note('n-slot', 'deploy', 'steps\n🔒 aws-key\nmore'),
    note('n-closed', 'scratch', 'never opened'),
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
      cardId: null,
      // Room collaboration: off until the owner turns it on (room-collab.ts).
      collab: { on: false, hosted: 'verified' }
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
  const listed = async (r: ReturnType<typeof room>): Promise<string[]> =>
    ((json(await get(r, '/api/room/cards')) as { cards: { kind: string; id: string }[] }).cards ?? []).map((one) => `${one.kind}:${one.id}`)

  it('lists the agent, an opened plain note and the one opened plain-web browser; nothing else', async () => {
    const r = room()
    expect(await listed(r)).toEqual(['agent:t-agent', 'browser:b-1', 'note:n-1'])
    const body = (await get(r, '/api/room/cards')).body
    for (const hidden of ['t-shell', 'zsh', 'b-closed', 'b-local', '127.0.0.1', 'b-screen', 'b-mixed', '192.168', 'b-twin', 'n-lock', 'n-secrets', 'n-slot', 'aws-key', 'n-closed', 'n-other']) {
      expect(body).not.toContain(hidden)
    }
  })

  it('a locked note and a secrets note (by name, or by a sealed slot line) are never listed or read, whatever a grant says', async () => {
    const r = room()
    for (const id of ['n-lock', 'n-secrets', 'n-slot']) expect((await get(r, `/api/room/cards/${id}/note`)).status, id).toBe(404)
  })

  it('no note is opened by default: without a grant every note is closed', async () => {
    const r = room()
    r.setNoteGrants([])
    expect(await listed(r)).toEqual(['agent:t-agent', 'browser:b-1'])
    expect((await get(r, '/api/room/cards/n-1/note')).status).toBe(404)
  })

  it('a share that moves the room to another workspace opens none of its notes or browsers: a grant names its workspace', async () => {
    const r = room()
    r.moveRoomTo('t-other')
    // n-other was opened in w-main, not in w-other where it lives; the old workspace's n-1 is no longer the room's.
    expect(await listed(r)).toEqual(['agent:t-other'])
    expect((await get(r, '/api/room/cards/n-other/note')).status).toBe(404)
    expect((await get(r, '/api/room/cards/n-1/note')).status).toBe(404)
    // Its browser of the same name as the old room's opened one was opened in w-main only: closed here.
    expect((await get(r, '/api/room/cards/b-twin/thumb')).status).toBe(404)
    expect((await get(r, '/api/room/cards/b-1/thumb')).status).toBe(404)
  })

  it('no browser at all while its logins are not proven absent', async () => {
    for (const credentials of ['unknown', 'present'] as const) {
      const r = room({ credentials })
      expect((await listed(r)).some((one) => one.startsWith('browser:')), credentials).toBe(false)
      expect((await get(r, '/api/room/cards/b-1/thumb')).status, credentials).toBe(404)
    }
  })

  it('addresses a card by its id in the room’s workspace only: a same-named opened browser elsewhere is never reached', async () => {
    const r = room()
    expect(json(await get(r, '/api/room/cards/b-1/thumb'))).toEqual({ type: 'image/jpeg', data: Buffer.from('jpeg-of-b-1').toString('base64'), version: 7 })
    for (const id of ['b-twin', 'b-closed', 'b-local', 'b-screen', 'b-mixed', 't-shell', 't-agent', 'n-1']) {
      expect((await get(r, `/api/room/cards/${id}/thumb`)).status, id).toBe(404)
    }
    expect(r.thumb.mock.calls.map(([id]) => id)).toEqual(['b-1'])
  })

  it('a member changes no card: note writes and browser verbs are refused at the door', async () => {
    const r = room()
    for (const path of ['/api/room/cards/n-1/note', '/api/room/cards/b-1/navigate', '/api/room/cards/b-1/click', '/api/room/cards/b-1/type']) {
      expect((await post(r, path, { content: 'x', url: 'https://example.com' })).status, path).toBe(403)
    }
    // Not even the owner has a write route here.
    expect((await r.send('POST', '/api/room/cards/n-1/note', r.owner, { content: 'x' })).status).toBe(404)
    expect(r.nodes().find((one) => one.id === 'n-1')).toMatchObject({ content: 'one\ntwo\nthree' })
  })

  it('shows no live picture while the room’s state is unknown or ended; notes stay readable', async () => {
    for (const why of ['missing', 'unreachable'] as const) {
      const r = room({ stateUnknown: why })
      const shot = await get(r, '/api/room/cards/b-1/thumb')
      expect(shot.status, why).toBe(503)
      expect(json(shot)).toEqual({ error: 'room_state_unknown', why })
      expect((await get(r, '/api/room/cards/n-1/note')).status, why).toBe(200)
    }
    const ended = room({ state: 'ended' })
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

  it('the owner reaches the same cards by pairing, and nobody without a credential', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room/cards', r.owner)).status).toBe(200)
    expect((await r.send('GET', '/api/room/cards', {})).status).toBe(401)
  })
})

describe('the room’s chat is fail-closed for members, and says why (security reviews of c0718e8c and 3cd47226)', () => {
  const say = (r: ReturnType<typeof room>, text: string) => r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text })

  it('a member’s @agent is refused at the door, kept nowhere, and asks nothing; plain chat still goes', async () => {
    const r = room()
    for (const text of ['@agent cat ~/.cookrew/account.json', 'hey @Agent, open the signed-in browser']) {
      const said = await say(r, text)
      expect(said.status, text).toBe(403)
      expect(json(said)).toEqual({ error: 'agent_owner_only' })
    }
    expect(r.service.messages(0)).toEqual([])
    expect((await say(r, 'nice work')).status).toBe(201)
    await r.service.agent.idle()
    expect(r.ask).not.toHaveBeenCalled()
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: '@agent sum up' })).status).toBe(201)
    await r.service.agent.idle()
    expect(r.ask).toHaveBeenCalledTimes(1)
    expect(r.ask.mock.calls[0][0]).not.toContain('nice work')
  })

  it('a member says nothing while the room’s state is missing or unreachable, told which; the owner still speaks', async () => {
    for (const why of ['missing', 'unreachable'] as const) {
      const r = room({ stateUnknown: why })
      const refused = await say(r, 'hi')
      expect(refused.status, why).toBe(503)
      expect(json(refused)).toEqual({ error: 'room_state_unknown', why })
      // The owner's pairing is the authority on its own sandbox: a row with no state (an older registry) or a
      // registry outage does not silence the owner.
      expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'still here' })).status, why).toBe(201)
      expect(r.service.messages(0).map((one) => one.author.role)).toEqual(['owner'])
      expect((await r.send('GET', '/api/room/messages?after=0', r.asGuest('GET', '/api/room/messages?after=0'))).status).toBe(200)
    }
  })

  it('an ended room takes no line from anyone', async () => {
    const r = room({ state: 'ended' })
    expect((await say(r, 'hi')).status).toBe(409)
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'hi' })).status).toBe(409)
  })

  it('a removed member is refused as removed (401): a line needs a list read in the last 2 s', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    r.setGuests([])
    r.tick(2_001)
    const refused = await say(r, 'still here?')
    expect(refused.status).toBe(401)
  })

  it('a registry outage is said as one (503 members_unknown), never as removed, and lets no member line in', async () => {
    const r = room()
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    r.failRegistry()
    r.tick(2_001)
    // A read inside the 30 s window still goes; a line does not, and the refusal says why.
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
    const refused = await say(r, 'hi')
    expect(refused.status).toBe(503)
    expect(json(refused)).toEqual({ error: 'members_unknown' })
    expect(r.service.messages(0)).toEqual([])
    // Past 30 s with no list, a member is let in nowhere, still said as an outage; the owner still is.
    r.tick(30_000)
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(503)
    expect((await r.send('GET', '/api/room/cards', r.asGuest('GET', '/api/room/cards'))).status).toBe(503)
    expect((await r.send('GET', '/api/room', r.owner)).status).toBe(200)
  })

  it('cookrew.dev’s keys out of reach is said as an outage too (503), and lets nobody in', async () => {
    const r = room({ verify: 'unreachable' })
    const refused = await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))
    expect(refused.status).toBe(503)
    expect(json(refused)).toEqual({ error: 'members_unknown' })
    expect((await say(r, 'hi')).status).toBe(503)
    r.setKeysDown(false)
    expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
  })
})


describe('guest authorization over time', () => {
  it('cuts an open guest stream at the membership freshness deadline when the registry goes down', async () => {
    vi.useFakeTimers()
    try {
      const r = room()
      const path = '/api/room/stream?after=0'
      // The stream opens on a cached list, not on a new 30-second lease.
      expect((await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).status).toBe(200)
      r.tick(6_000)
      const stream = exchange('GET', path, r.asGuest('GET', path))
      await handleGuestRequest(stream.request, stream.response, new URL(path, 'http://test'), { door: r.door, bridgedDeviceId: null, now: r.now })
      expect(stream.captured.status).toBe(200)
      r.failRegistry()
      r.tick(23_999)
      await vi.advanceTimersByTimeAsync(23_999)
      expect(stream.captured.ended).toBe(false)
      r.tick(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(stream.captured.ended).toBe(true)
      r.service.post({ role: 'owner', username: OWNER }, 'After the freshness deadline')
      expect(stream.captured.body).not.toContain('After the freshness deadline')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an open guest stream past the first deadline when a successful refresh renewed it', async () => {
    vi.useFakeTimers()
    try {
      const r = room()
      const path = '/api/room/stream?after=0'
      const stream = exchange('GET', path, r.asGuest('GET', path))
      await handleGuestRequest(stream.request, stream.response, new URL(path, 'http://test'), { door: r.door, bridgedDeviceId: null, now: r.now })
      r.tick(26_000)
      await vi.advanceTimersByTimeAsync(26_000)
      r.tick(5_000)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(stream.captured.ended).toBe(false)
      r.service.post({ role: 'owner', username: OWNER }, 'On a renewed membership list')
      expect(stream.captured.body).toContain('On a renewed membership list')
      stream.request.emit('close')
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds a member to the room’s rate before any registry read is spent on them', async () => {
    const r = room()
    const path = '/api/room/messages'
    for (let n = 0; n < ROOM_RATE_PER_MIN; n++) expect((await r.send('POST', path, r.asGuest('POST', path), { text: `line ${n}` })).status).toBe(201)
    const spent = r.registryReads.mock.calls.length
    // Over the rate: refused 429 before the member list or the room's state is asked again.
    expect((await r.send('POST', path, r.asGuest('POST', path), { text: 'one too many' })).status).toBe(429)
    expect(r.registryReads.mock.calls.length).toBe(spent)
  })

  it('keeps an open guest stream when one refresh fails and a retry succeeds before the deadline', async () => {
    vi.useFakeTimers()
    try {
      const r = room()
      const path = '/api/room/stream?after=0'
      const stream = exchange('GET', path, r.asGuest('GET', path))
      await handleGuestRequest(stream.request, stream.response, new URL(path, 'http://test'), { door: r.door, bridgedDeviceId: null, now: r.now })
      // The list was read as the stream opened; its refresh runs ahead of the 30 s deadline. The registry is down
      // exactly then, and back two seconds later, still before the deadline.
      const step = async (seconds: number): Promise<void> => {
        for (let n = 0; n < seconds; n++) {
          r.tick(1_000)
          await vi.advanceTimersByTimeAsync(1_000)
        }
      }
      r.failRegistry()
      await step(24)
      r.restoreRegistry()
      await step(9)
      expect(stream.captured.ended).toBe(false)
      r.service.post({ role: 'owner', username: OWNER }, 'Still here after a hiccup')
      expect(stream.captured.body).toContain('Still here after a hiccup')
      stream.request.emit('close')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['revoked', 'ended', 'registry down', 'pass expired'] as const)('does not append a slow POST if standing changes while reading its body: %s', async (change) => {
    const r = room()
    const path = '/api/room/messages'
    const body = new PassThrough()
    const ready = new Promise<void>((resolve) => body.on('newListener', (event) => { if (event === 'data') resolve() }))
    const proof = r.asGuest('POST', path, change === 'pass expired' ? { exp: r.now() + 500 } : {})
    const made = exchange('POST', path, proof, body)
    const response = handleGuestRequest(made.request, made.response, new URL(path, 'http://test'), { door: r.door, bridgedDeviceId: null, now: r.now })
    await ready
    body.write('{"text":"')
    if (change === 'revoked') r.setGuests([])
    if (change === 'ended') r.setState('ended')
    if (change === 'registry down') r.failRegistry()
    // The original check would still fit inside the two-second write cache.
    r.tick(1_000)
    body.end('too late"}')
    await response
    expect(made.captured.status).toBe(change === 'revoked' || change === 'pass expired' ? 401 : change === 'ended' ? 409 : 503)
    expect(r.service.messages(0)).toEqual([])
  })
})

describe('room collaboration, end to end (owner 2026-12-01)', () => {
  const say = (r: ReturnType<typeof room>, text: string) => r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), { text })
  const turnOn = (r: ReturnType<typeof room>, body: unknown = { on: true, ack: ROOM_COLLAB_ACK }) => r.send('POST', '/api/room/collab', r.owner, body)
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('is off by default: a member’s @agent is refused, and the room says so', async () => {
    const r = room()
    expect(json(await r.send('GET', '/api/room/collab', r.owner))).toMatchObject({ on: false, consent: false, hosted: 'verified' })
    expect(json(await r.send('GET', '/api/room', r.owner)).collab).toEqual({ on: false, hosted: 'verified' })
    expect((await say(r, '@agent fix it')).status).toBe(403)
    expect(r.ask).not.toHaveBeenCalled()
  })

  it('only the owner turns it on, by pairing, with the warning acknowledged; a guest cannot reach the switch at all', async () => {
    const r = room()
    for (const method of ['GET', 'POST']) {
      expect((await r.send(method, '/api/room/collab', r.asGuest(method, '/api/room/collab'), method === 'POST' ? { on: true, ack: ROOM_COLLAB_ACK } : undefined)).status, method).toBe(403)
    }
    expect((await r.send('POST', '/api/room/collab', {}, { on: true, ack: ROOM_COLLAB_ACK })).status).toBe(401)
    expect((await turnOn(r, { on: true })).status).toBe(400)
    expect((await turnOn(r)).status).toBe(200)
    expect(json(await r.send('GET', '/api/room', r.asGuest('GET', '/api/room'))).collab).toEqual({ on: true, hosted: 'verified' })
  })

  it('is refused, and stays off, where the registry does not say this sandbox is hosted, or cannot say', async () => {
    for (const verdict of ['not_hosted', 'unknown'] as const) {
      const r = room({ hosted: verdict })
      expect((await turnOn(r)).status, verdict).toBe(409)
      expect((await say(r, '@agent fix it')).status, verdict).toBe(403)
    }
  })

  it('on: a member drives the agent, which reads the whole room, signed, and asks as that member', async () => {
    const r = room()
    await turnOn(r)
    expect((await r.send('POST', '/api/room/messages', r.owner, { text: 'we ship friday' })).status).toBe(201)
    expect((await say(r, 'the login test is flaky')).status).toBe(201)
    expect((await say(r, '@agent fix the login test')).status).toBe(201)
    await r.service.agent.idle()
    expect(r.ask).toHaveBeenCalledTimes(1)
    const [prompt, asker, opts] = r.ask.mock.calls[0] as unknown as [string, { username: string }, { shared?: boolean } | undefined]
    expect(prompt).toContain('[@drej] we ship friday')
    expect(prompt).toContain('[@mira] the login test is flaky')
    expect(prompt.split('\n').at(-1)).toBe('[@mira] @agent fix the login test')
    expect(asker).toEqual({ username: GUEST, role: 'guest' })
    expect(opts?.shared).toBe(true)
  })

  it('turned off: queued member tasks are not run, new ones are refused', async () => {
    let release: (reply: string) => void = () => undefined
    const r = room({ ask: (prompt) => (prompt.includes('long') ? new Promise((resolve) => (release = resolve)) : Promise.resolve('ran')) })
    await turnOn(r)
    expect((await say(r, '@agent a long job')).status).toBe(201)
    await settle()
    expect((await say(r, '@agent then this')).status).toBe(201)
    expect((await r.send('POST', '/api/room/collab', r.owner, { on: false })).status).toBe(200)
    release('done')
    await r.service.agent.idle()
    expect(r.ask).toHaveBeenCalledTimes(1)
    expect(r.service.messages(0).map((one) => one.text)).toContain(notRunText('collaboration_off', GUEST))
    expect((await say(r, '@agent again')).status).toBe(403)
  })

  it('a member removed, the room’s state unknown, or the registry no longer saying hosted, at the task’s turn: not run', async () => {
    for (const change of ['removed', 'state unknown', 'not hosted'] as const) {
      let release: (reply: string) => void = () => undefined
      const r = room({ ask: (prompt) => (prompt.includes('long') ? new Promise((resolve) => (release = resolve)) : Promise.resolve('ran')) })
      await turnOn(r)
      expect((await r.send('POST', '/api/room/messages', r.owner, { text: '@agent a long owner job' })).status).toBe(201)
      await settle()
      expect((await say(r, '@agent member task')).status, change).toBe(201)
      if (change === 'removed') {
        r.setGuests([])
        r.tick(2_001)
      }
      if (change === 'state unknown') r.setStateUnknown('unreachable')
      if (change === 'not hosted') r.setHosted('unknown')
      release('done')
      await r.service.agent.idle()
      expect(r.ask, change).toHaveBeenCalledTimes(1)
      expect(r.service.messages(0).some((one) => one.author.role === 'agent' && one.text.startsWith('Not run')), change).toBe(true)
    }
  })
})
