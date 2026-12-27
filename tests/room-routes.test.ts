import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { StopAnswer } from '../src/main/stop-turn'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import { gunzipSync } from 'node:zlib'
import { sealProofHeaders } from '../src/main/seal-proof'
import { describe, expect, it, vi } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createGuestGate } from '../src/main/room/guest-gate'
import { createRoomLog } from '../src/main/room/room-log'
import { createRoomMembers } from '../src/main/room/room-members'
import { createRoomCards } from '../src/main/room/room-cards'
import { createRoomGrants } from '../src/main/room/room-grants'
import { createRoomCollab, ROOM_COLLAB_ACK, type HostedVerdict } from '../src/main/room/room-collab'
import { notRunText } from '../src/main/room/room-agent'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CanvasNode, NoteNodeData } from '../src/shared/model'
import { createRoomService } from '../src/main/room/room-service'
import { handleGuestRequest, handleRoomRoutes, type RoomDoor } from '../src/main/room/routes'
import { verifyV2GuestPass } from '../src/main/v2-call-token'
import { ROOM_RATE_PER_MIN } from '../src/shared/room'
import { isGuestRoute } from '../src/shared/room-guest-routes'
import { isGuestRoute as relayLetsThrough } from '../relay/src/canvas-policy'
import { createRoomArtifacts, type RoomArtifacts } from '../src/main/room/room-artifacts'
import { createArtifactBook } from '../src/main/artifact-book'
import { createArtifactDesk } from '../src/main/artifact-desk'
import { createArtifactHandoffs } from '../src/main/artifact-handoffs'
import { runArtifactTool } from '../src/main/artifact-tools'
import { readFileSync } from 'node:fs'
import { LooseWords, looseDoor } from '../src/main/loose-words'
import { setMenuAnswerer } from '../src/main/menu-answer'
import { ROOM_AGENTS_MOST, type RoomMakeAsk, type RoomMaker } from '../src/main/room/room-make'
import { deviceKey, GUEST, NOW, OWNER, PROOF_HEADER, proofHeader, registry, SANDBOX } from './support/room-fixtures'
import { wholeGzip } from './support/whole-gzip'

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

function room(options: { guests?: string[]; ask?: (prompt: string) => Promise<string>; hosted?: HostedVerdict; state?: 'open' | 'ended'; stateUnknown?: StateUnknown; verify?: 'unreachable'; canvas?: boolean; largeCanvas?: boolean; loose?: boolean; make?: boolean; artifacts?: RoomArtifacts } = {}) {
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
  // (w-other) holds its own agent, a note and a browser of the SAME NAME as the room's.
  const nodes: CanvasNode[] = canvasNodes()
  const elsewhere: CanvasNode[] = [
    { kind: 'terminal', id: 't-other', name: 'Claude', position: { x: 0, y: 0 }, size: { width: 600, height: 400 } } as unknown as CanvasNode,
    note('n-other', 'roadmap', 'next quarter'),
    browser('b-twin', 'Chrome', ['https://github.com/settings/tokens'])
  ]
  if (options.largeCanvas) {
    nodes.push(note('n-large-room', 'Room note', 'fixture'.repeat(3000)))
    elsewhere.push(note('n-large-own', 'Owner note', 'fixture'.repeat(3000)))
  }
  // The owner's grants, kept where the sandbox keeps its room (room-grants.ts).
  const grants = createRoomGrants({ file: path.join(mkdtempSync(path.join(tmpdir(), 'room-routes-grants-')), 'browser-grants.json') })
  const browsed = vi.fn(async (_card: string, _action: unknown) => 'done' as const)
  const writeNoteIn = (list: CanvasNode[], cardId: string, content: string, author: string): NoteNodeData | null => {
    const at = list.findIndex((one) => one.id === cardId && one.kind === 'note')
    if (at < 0) return null
    const written = { ...(list[at] as NoteNodeData), content, author }
    list.splice(at, 1, written)
    return written
  }
  let roomCard: string | null = 't-agent'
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
    owner: () => OWNER,
    grants,
    writeNote: (cardId, content, author) => writeNoteIn(nodes, cardId, content, author) ?? writeNoteIn(elsewhere, cardId, content, author),
    createNote: (workspaceId, content, author) => {
      const made = { ...(note(`n-new-${nodes.length}`, content.split('\n')[0] || 'untitled', content) as NoteNodeData), author }
      if (workspaceId === 'w-main') nodes.push(made)
      return made
    },
    browse: (card, action) => browsed(card.id, action),
    thumb,
    now
  })
  // With `canvas`, the sandbox's two workspaces as its store holds them: the room's (w-main) and another (w-other).
  const storeHeard: { name: string; fn: (payload: unknown) => void }[] = []
  const roster = { workspaces: [{ id: 'w-main', name: 'main' }, { id: 'w-other', name: 'other' }], activeId: 'w-other' }
  const stateOf = (id: string) => ({ nodes: id === 'w-main' ? nodes : id === 'w-other' ? elsewhere : [], edges: [], dirs: [] })
  const ownerOf = (nodeId: string): string | undefined =>
    nodes.some((one) => one.id === nodeId) ? 'w-main' : elsewhere.some((one) => one.id === nodeId) ? 'w-other' : undefined
  // The sandbox's Active-board pile (loose-words.ts), shared by the room (room-loose.ts); a take's dispatch is recorded.
  const dispatched = vi.fn(async (_terminalId: string, _text: string, _mayRun?: () => Promise<string | null>) => ({ status: 202, body: { dispatchId: 'd-1' } }))
  const pile = looseDoor(new LooseWords(mkdtempSync(path.join(tmpdir(), 'room-routes-loose-')), now, true), {
    focusedId: () => 'w-main',
    agentWorkspace: (terminalId) => ownerOf(terminalId) ?? null,
    wake: async () => undefined,
    dispatch: dispatched
  })
  const viewDoor: RoomDoor = options.canvas ? { service, gate, cards, workspaceId: () => (roomCard === null ? null : ownerOf(roomCard) ?? null) } : { service, gate, cards }
  // A Stop from the room's feed: what the app found became of it (stop-turn.ts).
  const stopped = vi.fn(async (_terminalId: string): Promise<StopAnswer> => 'stopped')
  const loosed: RoomDoor = options.loose ? { ...viewDoor, loose: () => pile, stop: stopped } : viewDoor
  // A member's make (room-make.ts): what was asked is recorded; `live` stands for the sandbox's running agents.
  const made: RoomMakeAsk[] = []
  let live = 1
  const maker: RoomMaker = {
    workspaceId: () => (roomCard === null ? null : ownerOf(roomCard) ?? null),
    liveAgents: () => live,
    harnesses: () => ['Claude Code', 'Codex'],
    make: (ask) => (made.push(ask), live++, { id: `t-made-${made.length}`, name: 'Made' })
  }
  const made0: RoomDoor = options.make ? { ...loosed, make: () => maker } : loosed
  const door: RoomDoor = options.artifacts ? { ...made0, artifacts: () => options.artifacts ?? null } : made0
  const deps = {
    multiInstance: () => false,
    store: options.canvas
      ? { focusedId: 'w-other', focusedState: stateOf('w-other'), workspaceState: stateOf, list: () => roster, bySlug: () => undefined, on: (name: string, fn: (payload: unknown) => void) => (storeHeard.push({ name, fn }), () => undefined), node: () => undefined, ownerOf, isMultiInstance: true }
      : { focusedId: 'w1', focusedState: { nodes: [], edges: [] }, workspaceState: () => ({ nodes: [], edges: [] }), list: () => ({ workspaces: [] }), bySlug: () => undefined, on: () => () => undefined, node: () => undefined },
    ptys: { get: () => null, on: () => () => undefined },
    turns: { list: () => [], on: () => () => undefined },
    activity: { on: () => () => undefined },
    events: { on: () => () => undefined },
    ops: options.canvas ? { listWorkspaces: () => roster, onUiCommand: () => () => undefined, gitInfo: async () => null } : { listWorkspaces: () => [], onUiCommand: () => () => undefined },
    presets: [],
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: ROOT,
    perDeviceOnly: () => false,
    pageDir: '/nonexistent',
    sandboxes: () => null,
    room: () => door,
    identity: { account: () => ({ username: OWNER, deviceId: SANDBOX, name: 'Lab' }), registryOrigin: () => 'https://cookrew.dev', admitted: { deviceFor: () => null, accepts: () => false, record: () => undefined, live: () => [] } }
  } as unknown as MobileServerDeps
  let at = clock
  const asGuest = (method: string, path: string, over: Record<string, unknown> = {}): Record<string, string> => {
    at += 1
    return { authorization: `Bearer ${reg.pass(key, { exp: clock + 600_000, ...over })}`, [PROOF_HEADER]: proofHeader(key, method, path, at) }
  }
  const open = async (method: string, path: string, headers: Record<string, string>) => {
    const made = exchange(method, path, headers)
    await handle(made.request, made.response, deps)
    return made
  }
  const send = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const made = exchange(method, path, body === undefined ? headers : { ...headers, 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body))
    await handle(made.request, made.response, deps)
    return made.captured
  }
  return {
    service,
    door,
    pile,
    dispatched,
    stopped,
    made,
    setLive: (next: number) => void (live = next),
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
    moveRoomTo: (card: string | null) => void (roomCard = card),
    storeSays: (name: string, payload: unknown) => storeHeard.filter((one) => one.name === name).forEach((one) => one.fn(payload)),
    roster,
    grants,
    browsed,
    nodes: () => nodes,
    asGuest,
    send,
    open,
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
    // Made by the sandbox's account (no creator written: the account's), a plain public page.
    browser('b-1', 'Chrome', ['https://github.com/cookrew/app/pull/128']),
    // Made by the member mira: hers to operate.
    { ...browser('b-mine', 'Docs', ['https://docs.cookrew.dev']), createdBy: GUEST } as CanvasNode,
    // A loopback page (Magpie), a device address, or one tab of a private console among public ones: never a member's.
    browser('b-local', 'Magpie', ['http://127.0.0.1:4310/']),
    browser('b-screen', 'Screen', ['screen://main']),
    browser('b-mixed', 'Mixed', ['https://example.com', 'http://192.168.1.1/admin']),
    note('n-1', 'plan', 'one\ntwo\nthree'),
    note('n-lock', 'locked', 'keep', true),
    note('n-secrets', 'Secrets', '# Secrets'),
    note('n-slot', 'deploy', 'steps\n🔒 aws-key\nmore'),
    note('n-2', 'scratch', 'just words'),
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

  it('compressed, the ended event is still read, and the gzip is whole', async () => {
    const r = room({ state: 'ended' })
    const server = http.createServer((request, response) => void handle(request, response, r.deps))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      expect(await wholeGzip(`http://127.0.0.1:${port}/api/room/stream?after=0`, { ...r.owner, host: HOST })).toContain('event: ended')
    } finally {
      server.close()
    }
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
      ['GET', '/api/state'],
      ['GET', '/api/files/raw?path=/etc/passwd'],
      ['GET', '/api/files/list'],
      ['GET', '/api/git'],
      ['GET', '/api/secrets'],
      ['GET', '/api/tuning'],
      ['POST', '/api/nodes/n-1'],
      // The canvas is read, never driven: a key, a resize, a write by any method.
      ['POST', '/api/terminal/t1/raw'],
      ['POST', '/api/terminal/t1/resize'],
      ['PUT', '/api/workspace'],
      ['POST', '/api/workspaces'],
      ['GET', '/api/artifact/a1'],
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

  it('lists the agent, every plain-web browser and every note but a locked or secrets one; no terminal', async () => {
    const r = room()
    expect(await listed(r)).toEqual(['agent:t-agent', 'browser:b-1', 'browser:b-mine', 'note:n-1', 'note:n-2'])
    const body = (await get(r, '/api/room/cards')).body
    for (const hidden of ['t-shell', 'zsh', 'b-local', '127.0.0.1', 'b-screen', 'b-mixed', '192.168', 'b-twin', 'n-lock', 'n-secrets', 'n-slot', 'aws-key', 'n-other']) {
      expect(body).not.toContain(hidden)
    }
  })

  it('says on each browser who made it and whether this member may operate it', async () => {
    const r = room()
    const cards = (json(await get(r, '/api/room/cards')) as { cards: Record<string, unknown>[] }).cards
    expect(cards.find((one) => one.id === 'b-1')).toMatchObject({ creator: OWNER, operable: false })
    expect(cards.find((one) => one.id === 'b-mine')).toMatchObject({ creator: GUEST, operable: true })
    // Who else was granted is the owner's to know.
    expect(cards.find((one) => one.id === 'b-1')).not.toHaveProperty('grantees')
  })

  it('a locked note and a secrets note (by name, or by a sealed slot line) are never listed, read or written', async () => {
    const r = room()
    for (const id of ['n-lock', 'n-secrets', 'n-slot']) {
      expect((await get(r, `/api/room/cards/${id}/note`)).status, id).toBe(404)
      expect((await post(r, `/api/room/cards/${id}/note`, { content: 'mine now' })).status, id).toBe(404)
    }
    expect(r.nodes().find((one) => one.id === 'n-lock')).toMatchObject({ content: 'keep' })
  })

  it('a member writes a note, and is recorded as its author', async () => {
    const r = room()
    const wrote = await post(r, '/api/room/cards/n-1/note', { content: 'one\ntwo\nthree\nfour' })
    expect(wrote.status).toBe(200)
    expect(json(wrote)).toMatchObject({ id: 'n-1', content: 'one\ntwo\nthree\nfour', author: GUEST })
    expect(r.nodes().find((one) => one.id === 'n-1')).toMatchObject({ content: 'one\ntwo\nthree\nfour', author: GUEST })
    const cards = (json(await get(r, '/api/room/cards')) as { cards: Record<string, unknown>[] }).cards
    expect(cards.find((one) => one.id === 'n-1')).toMatchObject({ lines: 4, author: GUEST })
  })

  it('a member makes a new note in the room’s workspace, authored by them', async () => {
    const r = room()
    const made = await post(r, '/api/room/cards', { kind: 'note', content: 'ideas\nfrom mira' })
    expect(made.status).toBe(201)
    const id = (json(made) as { id: string }).id
    expect(r.nodes().find((one) => one.id === id)).toMatchObject({ kind: 'note', content: 'ideas\nfrom mira', author: GUEST })
    // A browser or a terminal is never made this way.
    expect((await post(r, '/api/room/cards', { kind: 'browser', url: 'https://example.com' })).status).toBe(400)
    expect((await post(r, '/api/room/cards', { kind: 'terminal' })).status).toBe(400)
  })

  it('a member cannot write a note into a secrets note: a sealed slot line is refused', async () => {
    const r = room()
    expect((await post(r, '/api/room/cards/n-1/note', { content: 'x\n🔒 aws-key' })).status).toBe(400)
    expect((await post(r, '/api/room/cards', { kind: 'note', content: '🔒 token' })).status).toBe(400)
    expect(r.nodes().find((one) => one.id === 'n-1')).toMatchObject({ content: 'one\ntwo\nthree' })
  })

  it('a removed member, a stranger, an ended room and an unknown state write nothing', async () => {
    const removed = room()
    removed.setGuests([])
    expect((await post(removed, '/api/room/cards/n-1/note', { content: 'late' })).status).toBe(401)
    const stranger = room()
    expect((await post(stranger, '/api/room/cards/n-1/note', { content: 'hi' }, { sub: 'stranger', jti: 'jti-s' })).status).toBe(401)
    const ended = room({ state: 'ended' })
    expect((await post(ended, '/api/room/cards/n-1/note', { content: 'late' })).status).toBe(409)
    const unknown = room({ stateUnknown: 'unreachable' })
    expect((await post(unknown, '/api/room/cards/n-1/note', { content: 'late' })).status).toBe(503)
    for (const one of [removed, stranger, ended, unknown]) expect(one.nodes().find((n) => n.id === 'n-1')).toMatchObject({ content: 'one\ntwo\nthree' })
  })

  it('a share that moves the room to another workspace reaches none of the old one’s cards', async () => {
    const r = room()
    r.moveRoomTo('t-other')
    expect(await listed(r)).toEqual(['agent:t-other', 'browser:b-twin', 'note:n-other'])
    expect((await get(r, '/api/room/cards/n-1/note')).status).toBe(404)
    expect((await post(r, '/api/room/cards/n-1/note', { content: 'x' })).status).toBe(404)
    expect((await get(r, '/api/room/cards/b-1/thumb')).status).toBe(404)
  })

  it('addresses a card by its id in the room’s workspace only', async () => {
    const r = room()
    expect(json(await get(r, '/api/room/cards/b-1/thumb'))).toEqual({ type: 'image/jpeg', data: Buffer.from('jpeg-of-b-1').toString('base64'), version: 7 })
    for (const id of ['b-twin', 'b-local', 'b-screen', 'b-mixed', 't-shell', 't-agent', 'n-1']) {
      expect((await get(r, `/api/room/cards/${id}/thumb`)).status, id).toBe(404)
    }
    expect(r.thumb.mock.calls.map(([id]) => id)).toEqual(['b-1'])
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

describe('a browser card is operated by its creator, and by whom the creator granted', () => {
  const ALLY = 'ally'
  const asAlly = { sub: ALLY, jti: 'jti-ally' }
  const browse = (r: ReturnType<typeof room>, card: string, body: unknown, over: Record<string, unknown> = {}) =>
    r.send('POST', `/api/room/cards/${card}/browse`, r.asGuest('POST', `/api/room/cards/${card}/browse`, over), body)
  const grant = (r: ReturnType<typeof room>, card: string, username: string, on: boolean, headers = r.owner) => r.send('POST', `/api/room/cards/${card}/grants`, headers, { username, on })
  const click = { kind: 'click', x: 0.5, y: 0.5 }

  it('the creator operates it; an ungranted member is refused (403 not_granted), and nothing is done', async () => {
    const r = room({ guests: [GUEST, ALLY] })
    expect((await browse(r, 'b-mine', click)).status).toBe(200)
    const refused = await browse(r, 'b-mine', click, asAlly)
    expect(refused.status).toBe(403)
    expect(json(refused)).toEqual({ error: 'not_granted' })
    expect((await browse(r, 'b-1', click)).status).toBe(403)
    expect(r.browsed.mock.calls.map(([card, action]) => [card, action])).toEqual([['b-mine', click]])
  })

  it('one grant by the owner lets that member operate it; revoked, it is refused again', async () => {
    const r = room({ guests: [GUEST, ALLY] })
    const granted = await grant(r, 'b-1', GUEST, true)
    expect(granted.status).toBe(200)
    expect(json(granted)).toEqual({ cardId: 'b-1', creator: OWNER, grantees: [GUEST] })
    expect((await browse(r, 'b-1', { kind: 'navigate', url: 'https://example.com/docs' })).status).toBe(200)
    // Granted to mira, not to ally.
    expect((await browse(r, 'b-1', click, asAlly)).status).toBe(403)
    // Shown on the card, to the one it was granted to.
    const listed = (json(await r.send('GET', '/api/room/cards', r.asGuest('GET', '/api/room/cards'))) as { cards: Record<string, unknown>[] }).cards
    expect(listed.find((one) => one.id === 'b-1')).toMatchObject({ operable: true })
    // The owner reads who holds it.
    expect(json(await r.send('GET', '/api/room/cards/b-1/grants', r.owner))).toEqual({ cardId: 'b-1', creator: OWNER, grantees: [GUEST] })
    const owners = (json(await r.send('GET', '/api/room/cards', r.owner)) as { cards: Record<string, unknown>[] }).cards
    expect(owners.find((one) => one.id === 'b-1')).toMatchObject({ grantees: [GUEST], operable: true })
    expect((await grant(r, 'b-1', GUEST, false)).status).toBe(200)
    expect((await browse(r, 'b-1', click)).status).toBe(403)
  })

  it('a stranger and a removed member are refused, a grant notwithstanding', async () => {
    const r = room()
    await grant(r, 'b-1', GUEST, true)
    expect((await browse(r, 'b-1', click, { sub: 'stranger', jti: 'jti-s' })).status).toBe(401)
    r.setGuests([])
    // A change is decided on a list read in the last 2 s (room-members.ts): past it, the removal is seen.
    r.tick(2_001)
    expect((await browse(r, 'b-1', click)).status).toBe(401)
    expect((await browse(r, 'b-mine', click)).status).toBe(401)
    expect(r.browsed).not.toHaveBeenCalled()
  })

  it('only the owner grants: a guest cannot reach the route, a grant names a member, and only a card a member can see', async () => {
    const r = room()
    const path = '/api/room/cards/b-1/grants'
    expect((await r.send('POST', path, r.asGuest('POST', path), { username: GUEST, on: true })).status).toBe(403)
    expect((await r.send('GET', path, r.asGuest('GET', path))).status).toBe(403)
    expect((await grant(r, 'b-1', 'stranger', true)).status).toBe(400)
    expect((await grant(r, 'b-1', OWNER, true)).status).toBe(400)
    expect((await grant(r, 'b-local', GUEST, true)).status).toBe(404)
    expect((await grant(r, 'n-1', GUEST, true)).status).toBe(404)
    expect((await r.send('POST', path, r.owner, { username: GUEST })).status).toBe(400)
    expect(r.grants.of('b-1')).toEqual([])
  })

  it('the sandbox’s own account (the owner, as the room’s agent runs) is never gated', async () => {
    const r = room()
    const made = await r.send('POST', '/api/room/cards/b-mine/browse', r.owner, click)
    expect(made.status).toBe(200)
    expect(r.browsed).toHaveBeenCalledWith('b-mine', click)
  })

  it('every call checks again: an ended room, an unknown state, an address outside the room, a card not shown', async () => {
    const ended = room({ state: 'ended' })
    expect((await browse(ended, 'b-mine', click)).status).toBe(409)
    const unknown = room({ stateUnknown: 'missing' })
    expect((await browse(unknown, 'b-mine', click)).status).toBe(503)
    const r = room()
    for (const url of ['http://localhost:8643/', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'screen://main']) {
      const refused = await browse(r, 'b-mine', { kind: 'navigate', url })
      expect(refused.status, url).toBe(400)
      expect(json(refused), url).toMatchObject({ error: 'bad_address' })
    }
    expect((await browse(r, 'b-mine', { kind: 'evaluate', code: 'document.cookie' })).status).toBe(400)
    for (const id of ['b-local', 'b-screen', 'b-twin', 'n-1', 't-shell']) expect((await browse(r, id, click)).status, id).toBe(404)
    for (const one of [ended, unknown, r]) expect(one.browsed).not.toHaveBeenCalled()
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
    expect(prompt).toContain('drej: we ship friday')
    expect(prompt).toContain('mira: the login test is flaky')
    expect(prompt.split('\n').at(-1)).toBe('mira: @agent fix the login test')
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

describe('a member reads the room as the owner sees it (owner 2026-12-10)', () => {
  it('with no workspace to show, a canvas read is 404, never the focused workspace', async () => {
    const r = room()
    for (const path of ['/api/workspace', '/api/workspaces', '/api/events']) {
      const answer = await r.send('GET', path, r.asGuest('GET', path))
      expect(answer.status, path).toBe(404)
      expect(json(answer).error, path).toBe('no_room_workspace')
    }
  })

  it('reads the room’s one workspace, and the roster names it alone', async () => {
    const r = room({ canvas: true })
    const list = await r.send('GET', '/api/workspaces', r.asGuest('GET', '/api/workspaces'))
    expect(list.status).toBe(200)
    expect(json(list)).toEqual({ workspaces: [{ id: 'w-main', name: 'main' }], activeId: 'w-main' })
    const canvas = await r.send('GET', '/api/workspace', r.asGuest('GET', '/api/workspace'))
    expect(canvas.status).toBe(200)
    const ids = (json(canvas).nodes as { id: string }[]).map((one) => one.id)
    expect(ids).toContain('t-agent')
    expect(ids).not.toContain('t-other')
  })

  it('follows the room when a share moves it, and says 404 while it has no card', async () => {
    const r = room({ canvas: true })
    r.moveRoomTo('t-other')
    expect(json(await r.send('GET', '/api/workspaces', r.asGuest('GET', '/api/workspaces'))).activeId).toBe('w-other')
    r.moveRoomTo(null)
    expect((await r.send('GET', '/api/workspace', r.asGuest('GET', '/api/workspace'))).status).toBe(404)
  })

  it('a card of another workspace is not there, and nothing is typed or changed', async () => {
    const r = room({ canvas: true })
    for (const path of ['/api/terminal/t-other/turns', '/api/terminal/t-other/latest', '/api/terminal/t-other/trace?afterIndex=1', '/api/terminal/t-other/stream?limit=20', '/api/terminal/t-other/stream/open']) {
      expect((await r.send('GET', path, r.asGuest('GET', path))).status, path).toBe(404)
    }
    for (const [method, path] of [['POST', '/api/terminal/t-agent/raw'], ['POST', '/api/terminal/t-agent/input'], ['POST', '/api/terminal/t-agent/resize'], ['DELETE', '/api/nodes/t-agent'], ['POST', '/api/workspaces/switch']]) {
      expect((await r.send(method, path, r.asGuest(method, path), {})).status, `${method} ${path}`).toBe(403)
    }
    expect(r.ask).not.toHaveBeenCalled()
  })

  it('nobody off the list, and no pass without its proof', async () => {
    const r = room({ canvas: true })
    r.setGuests([])
    expect((await r.send('GET', '/api/workspace', r.asGuest('GET', '/api/workspace'))).status).toBe(401)
    r.setGuests([GUEST])
    expect((await r.send('GET', '/api/workspace', { authorization: `Bearer ${r.passFor()}` })).status).toBe(401)
    // A proof for another route opens nothing.
    expect((await r.send('GET', '/api/workspace', r.asGuest('GET', '/api/workspaces'))).status).toBe(401)
  })

  it('the owner’s own route is unchanged by any of this', async () => {
    const r = room({ canvas: true })
    const list = await r.send('GET', '/api/workspaces', r.owner)
    expect(list.status).toBe(200)
    expect((json(list).workspaces as unknown[]).length).toBe(2)
  })
})

describe('the member’s live stream', () => {
  it('carries the room’s frames by name and drops the owner’s', async () => {
    const { memberStreamOnly, MEMBER_STREAM_EVENTS } = await import('../src/main/mobile-server')
    const written: string[] = []
    const response = { write: (chunk: string) => (written.push(chunk), true) } as unknown as http.ServerResponse
    memberStreamOnly(response)
    for (const name of ['workspace', 'activity', 'event', 'board', 'inbox', 'hitl-book', 'skin', 'sous', 'use', 'reach', 'guides', 'handoffs', 'workspace-gzip', 'snapshot-gzip', 'rest-gzip']) {
      response.write(`event: ${name}\ndata: {}\n\n`)
    }
    response.write(':hb\n\n')
    expect(written).toEqual(['event: workspace\ndata: {}\n\n', 'event: activity\ndata: {}\n\n', ':hb\n\n'])
    expect(MEMBER_STREAM_EVENTS.has('event')).toBe(false)
  })

  it('carries the heartbeat startSse writes, so a quiet room is not taken for a dead stream', async () => {
    const { memberStreamOnly } = await import('../src/main/mobile-server')
    const { SSE_HEARTBEAT_FRAME } = await import('../src/main/mobile-http')
    const written: string[] = []
    const response = { write: (chunk: string) => (written.push(chunk), true) } as unknown as http.ServerResponse
    memberStreamOnly(response)
    response.write(SSE_HEARTBEAT_FRAME)
    expect(written).toEqual([SSE_HEARTBEAT_FRAME])
  })

  // See postmortem/2026-12-27-a-room-members-stream-could-carry-the-owners-frames.md
  it('is plain and by name whatever its request asks: a member turns no compression on', async () => {
    const { MEMBER_STREAM_EVENTS } = await import('../src/main/mobile-server')
    const { STREAM_GZIP_HEADER } = await import('../src/main/mobile-http')
    const names = (body: string): string[] => [...body.matchAll(/^event: ([^\n]*)$/gm)].map((one) => one[1])
    // A change in the owner's other workspace: the stream tells the owner of it.
    const elsewhere = { type: 'node.updated', workspaceId: 'w-other', words: 'next quarter' }
    const mine = room({ canvas: true })
    const own = await mine.open('GET', '/api/events', mine.owner)
    mine.storeSays('op', elsewhere)
    expect(own.captured.body).toContain(`event: event\ndata: ${JSON.stringify(elsewhere)}`)
    own.response.end()
    for (const asked of [{}, { [STREAM_GZIP_HEADER]: '1' }, { [STREAM_GZIP_HEADER]: 'event' }, { 'accept-encoding': 'gzip' }] as Record<string, string>[]) {
      const said = JSON.stringify(asked)
      const r = room({ canvas: true })
      const stream = await r.open('GET', '/api/events', { ...r.asGuest('GET', '/api/events'), ...asked })
      r.storeSays('op', elsewhere)
      // A compressor writes on a later turn.
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(stream.captured.headers['content-encoding'], said).toBeUndefined()
      const pieces = stream.captured.body.split('\n\n').filter((one) => one !== '')
      expect(pieces.filter((one) => !/^(:|event: [a-z-]+\ndata: )/.test(one)), said).toEqual([])
      const sent = names(stream.captured.body)
      expect(sent, said).toContain('workspace')
      expect(sent.filter((name) => !MEMBER_STREAM_EVENTS.has(name)), said).toEqual([])
      expect(stream.captured.body, said).not.toContain('next quarter')
      stream.response.end()
    }
  })

  it('the owner’s streams are plain inside a seal, however they are asked for', async () => {
    const { STREAM_GZIP_EVENT, STREAM_GZIP_HEADER } = await import('../src/main/mobile-http')
    const { sealProofHeaders } = await import('../src/main/seal-proof')
    for (const path of ['/api/events', '/api/room/stream?after=0']) {
      for (const asked of [{ 'accept-encoding': 'gzip' }, { [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT }, { [STREAM_GZIP_HEADER]: '1' }] as Record<string, string>[]) {
        const r = room({ canvas: true })
        const sealed = await r.open('GET', path, { ...r.owner, ...sealProofHeaders(), ...asked })
        expect(sealed.captured.headers['content-type'], path).toContain('text/event-stream')
        expect(sealed.captured.headers['content-encoding'], `${path} ${JSON.stringify(asked)}`).toBeUndefined()
        sealed.response.end()
      }
      const r = room({ canvas: true })
      const open = await r.open('GET', path, { ...r.owner, 'accept-encoding': 'gzip' })
      expect(open.captured.headers['content-encoding'], path).toBe('gzip')
      open.response.end()
    }
  })

  it('packs only the owner’s full opening canvas when the sealed reader asks', async () => {
    const r = room({ canvas: true, largeCanvas: true })
    const query = '/api/events?canvas=1&changes=1'
    const path = `${query}&opening=gzip`
    const frame = /^event: workspace\ndata: (.*)$/m
    const sealed = { ...r.owner, ...sealProofHeaders() }
    const refusal = await r.open('GET', path, sealProofHeaders())
    expect(refusal.captured.status).toBe(401)
    const plain = await r.open('GET', query, sealed)
    const unsealed = await r.open('GET', path, r.owner)
    const packed = await r.open('GET', path, sealed)
    for (const stream of [plain, unsealed, packed]) stream.response.end()
    const expected = frame.exec(plain.captured.body)![1]
    expect(frame.exec(unsealed.captured.body)![1]).toBe(expected)
    expect(packed.captured.headers['content-encoding']).toBeUndefined()
    const member = Buffer.from(JSON.parse(/^event: workspace-gzip\ndata: (.*)$/m.exec(packed.captured.body)?.[1] ?? 'null'), 'base64')
    expect(member[3] & 4).toBe(4)
    expect(gunzipSync(member).toString()).toBe(expected)

    const live = await r.open('GET', '/api/events?opening=gzip', sealed)
    r.storeSays('change', { nodes: [note('later', 'Later', 'updated'.repeat(3000))], edges: [] })
    live.response.end()
    expect(live.captured.body.match(/^event: workspace-gzip$/gm)).toHaveLength(1)
    expect(frame.exec(live.captured.body)?.[1]).toContain('updatedupdated')

    const current = await r.open('GET', `${path}&have=${JSON.parse(expected).tag}`, sealed)
    current.response.end()
    expect(current.captured.body).not.toMatch(/^event: workspace(?:-gzip)?$/m)
    // One that names a canvas this machine no longer knows is sent the whole document, packed as well.
    const unknown = await r.open('GET', `${path}&have=another`, sealed)
    unknown.response.end()
    const again = Buffer.from(JSON.parse(/^event: workspace-gzip\ndata: (.*)$/m.exec(unknown.captured.body)?.[1] ?? 'null'), 'base64')
    expect(again[3] & 4).toBe(4)
    expect(gunzipSync(again).toString()).toBe(expected)
    // One whose canvas it still knows is sent what changed since, plain, however long that is.
    const store = r.deps.store as unknown as { focusedState: { nodes: CanvasNode[] } }
    store.focusedState = { ...store.focusedState, nodes: [...store.focusedState.nodes, note('n-since', 'Since', 'changed'.repeat(3000))] }
    const since = await r.open('GET', `${path}&have=${JSON.parse(expected).tag}`, sealed)
    since.response.end()
    expect(since.captured.body).toMatch(/^event: workspace-patch\ndata: .*changedchanged/m)
    expect(since.captured.body).not.toContain('-gzip')
  })

  it('keeps the member’s opening canvas plain, with the existing route and frame filters', async () => {
    const r = room({ canvas: true, largeCanvas: true })
    const path = '/api/events'
    const headers = { ...sealProofHeaders(), ...r.asGuest('GET', path) }
    const stream = await r.open('GET', path, headers)
    stream.response.end()
    expect(stream.captured.body).toContain('event: workspace\ndata: ')
    expect(stream.captured.body).toContain('Room note')
    expect(stream.captured.body).not.toContain('Owner note')
    const asked = `${path}?opening=gzip`
    const denied = await r.open('GET', asked, { ...sealProofHeaders(), ...r.asGuest('GET', asked) })
    expect(denied.captured.status).toBe(403)
    expect(denied.captured.body).not.toContain('workspace-gzip')
  })

  it('past the route list a member is still sent the canvas plain', async () => {
    const { answerMemberView } = await import('../src/main/mobile-server')
    const r = room({ canvas: true, largeCanvas: true })
    const asked = '/api/events?opening=gzip'
    const made = exchange('GET', asked, { ...sealProofHeaders(), ...r.asGuest('GET', asked) })
    await answerMemberView(made.request, made.response, new URL(`http://room.test${asked}`), r.deps, 'w-main')
    made.response.end()
    expect(made.captured.body).toContain('event: workspace\ndata: ')
    expect(made.captured.body).toContain('Room note')
    expect(made.captured.body).not.toContain('Owner note')
    expect(made.captured.body).not.toContain('-gzip')
  })

  it('writes nothing it cannot read as one frame on the list', async () => {
    const { memberStreamOnly } = await import('../src/main/mobile-server')
    const { gzipSync } = await import('node:zlib')
    const written: unknown[] = []
    const response = { write: (chunk: unknown) => (written.push(chunk), true) } as unknown as http.ServerResponse
    memberStreamOnly(response)
    const inbox = 'event: inbox\ndata: {"of":"the owner"}\n\n'
    // Compressed, a frame's name is not there to read.
    response.write(gzipSync(inbox))
    // Nor is it the first thing in a piece that holds two, or in one with no name.
    response.write(`event: workspace\ndata: {}\n\n${inbox}`)
    response.write(`:ok\n\n${inbox}`)
    response.write('data: {"of":"the owner"}\n\n')
    response.write(new Uint8Array([1, 2, 3]))
    expect(written).toEqual([])
    response.write(':ok\n\n')
    response.write(Buffer.from('event: workspace\ndata: {}\n\n'))
    expect(written.map(String)).toEqual([':ok\n\n', 'event: workspace\ndata: {}\n\n'])
  })

  it('a member’s activity is the room’s cards alone', async () => {
    const r = room({ canvas: true })
    ;(r.deps as unknown as { turns: { list: () => unknown[] } }).turns.list = () => [{ terminalId: 't-agent' }, { terminalId: 't-other' }]
    const answer = await r.send('GET', '/api/activity', r.asGuest('GET', '/api/activity'))
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual([{ terminalId: 't-agent' }])
    // Nor, in a turn, the lines of its screen (activity-wire.ts).
    ;(r.deps as unknown as { turns: { list: () => unknown[] } }).turns.list = () => [{ terminalId: 't-agent', phase: 'thinking', prompt: 'Go', lines: ['on the screen'] }]
    expect((await r.send('GET', '/api/activity', r.asGuest('GET', '/api/activity'))).body).not.toContain('on the screen')
  })
})

describe('a member’s canvas lasts as long as their standing (security review)', () => {
  it('later roster frames on the live stream name the room’s workspace alone', async () => {
    const r = room({ canvas: true })
    const stream = await r.open('GET', '/api/events', r.asGuest('GET', '/api/events'))
    const before = stream.captured.body
    // The owner renames a workspace: the store's frame names the whole sandbox.
    r.storeSays('workspaces', { ...r.roster, workspaces: [...r.roster.workspaces, { id: 'w-new', name: 'secret plans' }] })
    // Either nothing new (the room's roster unchanged, a repeat is not sent) or the room's alone.
    expect(stream.captured.body.slice(before.length)).not.toContain('secret plans')
    const frames = stream.captured.body.split('\n\n').filter((one) => one.startsWith('event: workspaces'))
    expect(frames.length).toBeGreaterThanOrEqual(1)
    for (const frame of frames) expect(frame).not.toContain('w-other')
    stream.response.end()
  })

  it('taken off the list, an open stream of the canvas is cut', async () => {
    const r = room({ canvas: true })
    const stream = await r.open('GET', '/api/events', r.asGuest('GET', '/api/events'))
    expect(stream.response.destroy).not.toHaveBeenCalled()
    r.setGuests([])
    r.tick(2_001)
    await r.members.refresh()
    expect(stream.response.destroy).toHaveBeenCalled()
  })

  it('an ended room’s canvas is not read, though its chat still is', async () => {
    const r = room({ canvas: true, state: 'ended' })
    const answer = await r.send('GET', '/api/workspace', r.asGuest('GET', '/api/workspace'))
    expect(answer.status).toBe(409)
    expect((await r.send('GET', '/api/room/messages?after=0', r.asGuest('GET', '/api/room/messages?after=0'))).status).toBe(200)
  })

  it('the live stream takes the boot nonce and no flag that makes the sandbox work fleet-wide', async () => {
    const r = room({ canvas: true })
    for (const path of ['/api/events?board=1', '/api/events?route=2', '/api/events?boot=x&board=1']) {
      expect((await r.send('GET', path, r.asGuest('GET', path))).status, path).toBe(403)
    }
  })
})

describe('the room shares the sandbox’s Active board (owner 2026-12-20)', () => {
  const read = (r: ReturnType<typeof room>) => r.send('GET', '/api/room/messages?loose=1', r.asGuest('GET', '/api/room/messages?loose=1'))
  const say = (r: ReturnType<typeof room>, body: unknown) => r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), body)

  it('rides routes the relay already lets a member reach', () => {
    expect(isGuestRoute('GET', 'api/room/messages?loose=1')).toBe(true)
    expect(isGuestRoute('POST', 'api/room/messages')).toBe(true)
  })

  it('shows a member the words the owner left waiting, and keeps theirs under their own id', async () => {
    const r = room({ canvas: true, loose: true })
    r.pile.add('w-main', '你们在干嘛', OWNER)
    const seen = await read(r)
    expect(seen.status).toBe(200)
    expect((json(seen).loose as { text: string; who: string }[]).map((w) => `${w.who}: ${w.text}`)).toEqual([`${OWNER}: 你们在干嘛`])
    // The body's speaker is never read: the door says who.
    const said = await say(r, { loose: 'add', text: '我也看看', who: OWNER })
    expect(said.status).toBe(201)
    expect((json(said).word as { who: string }).who).toBe(GUEST)
    expect(r.pile.list('w-main').loose.map((w) => w.who)).toEqual([OWNER, GUEST])
    // A word for the board is not a line of the room's chat.
    expect(r.service.messages(0, 200).some((m) => m.text === '我也看看')).toBe(false)
  })

  it('lets a member take back their own words only', async () => {
    const r = room({ canvas: true, loose: true })
    const owners = r.pile.add('w-main', 'owner words', OWNER)
    const mine = r.pile.add('w-main', 'member words', GUEST)
    expect((await say(r, { loose: 'drop', id: owners.id })).status).toBe(403)
    expect((await say(r, { loose: 'drop', id: mine.id })).status).toBe(200)
    expect(r.pile.list('w-main').loose.map((w) => w.text)).toEqual(['owner words'])
  })

  it('a member’s @ takes the pile only while collaboration is on, and only into the room’s own agents', async () => {
    const r = room({ canvas: true, loose: true })
    r.pile.add('w-main', '你们在干嘛', OWNER)
    expect(json(await say(r, { loose: 'take', terminalId: 't-agent', text: '看一下' }))).toEqual({ error: 'agent_owner_only' })
    expect(r.dispatched).not.toHaveBeenCalled()
    expect((await r.send('POST', '/api/room/collab', r.owner, { on: true, ack: ROOM_COLLAB_ACK })).status).toBe(200)
    expect((await say(r, { loose: 'take', terminalId: 't-other', text: '看一下' })).status).toBe(404)
    const took = await say(r, { loose: 'take', terminalId: 't-agent', text: '看一下' })
    expect(took.status).toBe(200)
    expect(r.dispatched).toHaveBeenCalledWith('t-agent', `${OWNER}: 你们在干嘛\n${GUEST}: 看一下`, expect.any(Function))
    expect(r.pile.list('w-main').loose).toEqual([])
  })

  it('a member’s @Name with nothing waiting prompts that agent, said as the member (L444)', async () => {
    const r = room({ canvas: true, loose: true })
    expect((await r.send('POST', '/api/room/collab', r.owner, { on: true, ack: ROOM_COLLAB_ACK })).status).toBe(200)
    const took = await say(r, { loose: 'take', terminalId: 't-agent', text: '帮我跑一下测试' })
    expect(took.status).toBe(200)
    expect(r.dispatched).toHaveBeenCalledWith('t-agent', `${GUEST}: 帮我跑一下测试`, expect.any(Function))
  })

  it('checks a member’s handover again at its turn: collaboration turned off while it waited stops it', async () => {
    const r = room({ canvas: true, loose: true })
    expect((await r.send('POST', '/api/room/collab', r.owner, { on: true, ack: ROOM_COLLAB_ACK })).status).toBe(200)
    expect((await say(r, { loose: 'take', terminalId: 't-agent', text: 'go' })).status).toBe(200)
    const atTurn = r.dispatched.mock.calls[0][2] as unknown as () => Promise<string | null>
    expect(await atTurn()).toBeNull()
    expect((await r.send('POST', '/api/room/collab', r.owner, { on: false })).status).toBe(200)
    expect(await atTurn()).toBe('collaboration_off')
  })

  it('a member answers an agent’s question and stops its turn only with collaboration on, and the feed says who (L446)', async () => {
    const r = room({ canvas: true, loose: true })
    const answered = vi.fn(async () => ({ ok: true }))
    setMenuAnswerer(answered as unknown as Parameters<typeof setMenuAnswerer>[0])
    const menu = { loose: 'menu', terminalId: 't-agent', answer: { menu: 'm-1', act: { kind: 'row', index: 0 } }, label: 'Yes', who: OWNER }
    expect(json(await say(r, menu))).toEqual({ error: 'agent_owner_only' })
    expect(json(await say(r, { loose: 'stop', terminalId: 't-agent' }))).toEqual({ error: 'agent_owner_only' })
    expect(answered).not.toHaveBeenCalled()
    expect(r.stopped).not.toHaveBeenCalled()

    expect((await r.send('POST', '/api/room/collab', r.owner, { on: true, ack: ROOM_COLLAB_ACK })).status).toBe(200)
    expect((await say(r, { ...menu, terminalId: 't-other' })).status).toBe(404)
    expect((await say(r, { loose: 'menu', terminalId: 't-agent', answer: { menu: 'm-1', act: { kind: 'keys', seq: 'rm -rf' } } })).status).toBe(400)
    expect(json(await say(r, menu))).toEqual({ ok: true })
    expect(answered).toHaveBeenCalledWith('t-agent', { menu: 'm-1', act: { kind: 'row', index: 0 } })
    // Only a turn that stopped is told to the room.
    r.stopped.mockResolvedValueOnce('still_running')
    const refused = await say(r, { loose: 'stop', terminalId: 't-agent' })
    expect([refused.status, json(refused)]).toEqual([409, { error: 'still_running' }])
    r.stopped.mockResolvedValueOnce('unknown')
    expect(json(await say(r, { loose: 'stop', terminalId: 't-agent' }))).toEqual({ ok: true, stop: 'unknown' })
    expect(r.pile.list('w-main').acts.map((a) => a.act)).toEqual(['answered'])
    expect(json(await say(r, { loose: 'stop', terminalId: 't-agent' }))).toEqual({ ok: true, stop: 'stopped' })
    expect(r.stopped).toHaveBeenCalledWith('t-agent')
    // Said as the member, never as the body says.
    expect(r.pile.list('w-main').acts.map((a) => `${a.who} ${a.act} ${a.words ?? ''}`.trim())).toEqual([`${GUEST} answered Yes`, `${GUEST} stopped`])
    setMenuAnswerer(null as unknown as Parameters<typeof setMenuAnswerer>[0])
  })

  it('is 404 on a room that keeps no board', async () => {
    const r = room({ canvas: true })
    expect((await read(r)).status).toBe(404)
    expect((await say(r, { loose: 'add', text: 'hi' })).status).toBe(404)
  })
})

describe('a member makes an agent for themselves (owner 2026-12-20)', () => {
  const say = (r: ReturnType<typeof room>, body: unknown) => r.send('POST', '/api/room/messages', r.asGuest('POST', '/api/room/messages'), body)
  const collabOn = async (r: ReturnType<typeof room>) =>
    expect((await r.send('POST', '/api/room/collab', r.owner, { on: true, ack: ROOM_COLLAB_ACK })).status).toBe(200)

  it('is refused while the owner’s collaboration is off, and nothing is made', async () => {
    const r = room({ canvas: true, make: true })
    expect(json(await say(r, { make: 'agent', preset: 'Codex', text: '帮我查一下 bug' }))).toEqual({ error: 'agent_owner_only' })
    expect(r.made).toEqual([])
  })

  it('makes it in the room’s workspace, marked as the caller’s, never as the body says', async () => {
    const r = room({ canvas: true, make: true })
    await collabOn(r)
    const said = await say(r, { make: 'agent', preset: 'Codex', text: '帮我查一下 bug', madeBy: OWNER, loose: true, tune: { model: 'gpt' } })
    expect(said.status).toBe(201)
    expect(json(said)).toEqual({ id: 't-made-1', name: 'Made', madeBy: GUEST })
    expect(r.made).toEqual([{ workspaceId: 'w-main', preset: 'Codex', prompt: '帮我查一下 bug', madeBy: GUEST, loose: true, tune: { model: 'gpt' } }])
    // A make is not a line of the room's chat.
    expect(r.service.messages(0, 200).some((m) => m.text.includes('帮我查一下'))).toBe(false)
  })

  it('takes only an agent’s harness and real words', async () => {
    const r = room({ canvas: true, make: true })
    await collabOn(r)
    expect(json(await say(r, { make: 'agent', preset: 'Shell', text: 'ls' }))).toEqual({ error: 'unknown_harness' })
    expect(json(await say(r, { make: 'agent', preset: 'Codex', text: '   ' }))).toEqual({ error: 'bad_text' })
    expect(json(await say(r, { make: 'room', preset: 'Codex', text: 'hi' }))).toEqual({ error: 'unknown_make' })
    expect(r.made).toEqual([])
  })

  it(`stops at ${ROOM_AGENTS_MOST} live agents in the sandbox and says the number`, async () => {
    const r = room({ canvas: true, make: true })
    await collabOn(r)
    r.setLive(ROOM_AGENTS_MOST)
    expect(json(await say(r, { make: 'agent', preset: 'Codex', text: 'one more' }))).toEqual({ error: 'agents_full', most: ROOM_AGENTS_MOST })
    r.setLive(ROOM_AGENTS_MOST - 1)
    expect((await say(r, { make: 'agent', preset: 'Codex', text: 'one more' })).status).toBe(201)
  })

  it('is refused for someone no longer on the room’s list', async () => {
    const r = room({ canvas: true, make: true })
    await collabOn(r)
    r.setGuests([])
    expect((await say(r, { make: 'agent', preset: 'Codex', text: 'hi' })).status).toBe(401)
    expect(r.made).toEqual([])
  })

  it('answers an ask with an id at once, makes it once, and a retry of that id gets the same agent (QA 0.8.195)', async () => {
    const r = room({ canvas: true, make: true })
    await collabOn(r)
    const ask = { make: 'agent', preset: 'Codex', text: '只回复 PONG', requestId: 'req-0001-abcd' }
    const first = await say(r, ask)
    expect(first.status).toBe(202)
    expect(json(first)).toEqual({ making: true })
    await new Promise((resolve) => setImmediate(resolve))
    expect(r.made).toHaveLength(1)
    // The answer was lost on the way back: the member asks again with the same id.
    const again = await say(r, ask)
    expect(again.status).toBe(201)
    expect(json(again)).toEqual({ id: 't-made-1', name: 'Made', madeBy: GUEST })
    expect((await say(r, ask)).status).toBe(201)
    expect(r.made).toHaveLength(1)
    // A new id is a new ask.
    expect((await say(r, { ...ask, requestId: 'req-0002-abcd' })).status).toBe(202)
    await new Promise((resolve) => setImmediate(resolve))
    expect(r.made).toHaveLength(2)
  })

  it('counts agents still being made against the ceiling', async () => {
    const r = room({ canvas: true, make: true })
    await collabOn(r)
    r.setLive(ROOM_AGENTS_MOST - 1)
    const [a, b] = await Promise.all([
      say(r, { make: 'agent', preset: 'Codex', text: 'one', requestId: 'req-ceil-0001' }),
      say(r, { make: 'agent', preset: 'Codex', text: 'two', requestId: 'req-ceil-0002' })
    ])
    expect([a.status, b.status].sort()).toEqual([202, 409])
  })

  it('is 404 on a room that makes no agents', async () => {
    const r = room({ canvas: true })
    expect((await say(r, { make: 'agent', preset: 'Codex', text: 'hi' })).status).toBe(404)
  })
})

describe('an artifact handed to a member (room-artifacts.ts), through the door', () => {
  async function handed() {
    const dir = mkdtempSync(path.join(tmpdir(), 'room-routes-artifacts-'))
    const book = createArtifactBook({ dir: path.join(dir, 'a'), fileStore: path.join(dir, 'f') })
    const handoffs = createArtifactHandoffs({ file: path.join(dir, 'h.json'), opened: () => {}, closed: () => {} })
    const desk = createArtifactDesk({ book, handoffs, person: () => OWNER, showVersion: () => {}, tellAgent: async () => true, agentNamed: () => null })
    const host = {
      book, handoffs, readable: (_c: unknown, f: string) => f,
      show: (_c: unknown, record: { meta: { id: string; title: string } }) => (book.setCard(record.meta.id, 'b-art'), { cardId: 'b-art', cardName: record.meta.title }),
      recipients: async () => [OWNER, GUEST], person: () => OWNER, machine: () => 'Lab'
    }
    const agent = { id: 't-agent', name: 'Claude', workspaceId: 'w-main', workspaceName: 'main', harness: 'claude' }
    const run = (tool: string, input: Record<string, unknown>) => runArtifactTool(host, agent, tool, input, { readFile: (f) => readFileSync(f), now: Date.now })
    const one = await run('artifact_publish', { title: 'Quote', content: '<p>Price 10</p>' })
    const id = one.artifact_id as string
    await run('handoff', { artifact_id: id, ask: 'Check the price', to: GUEST, wait: false })
    const artifacts = createRoomArtifacts({
      book, desk, handoffs, workspaceId: () => 'w-main',
      fileOf: () => ({ kind: 'file', name: 'quote.html', mime: 'text/html; charset=utf-8', path: book.versionPath(id, 1)!, size: 15, mtimeMs: 0, stored: null })
    })
    return { r: room({ canvas: true, artifacts }), id, run, handoffs }
  }

  it('reaches the member it was handed to, who comments and hands it back, and the agent reads it', async () => {
    const { r, id, run, handoffs } = await handed()
    const list = await r.send('GET', '/api/room/handoffs', r.asGuest('GET', '/api/room/handoffs'))
    expect(list.status).toBe(200)
    expect(JSON.parse(list.body)).toEqual([expect.objectContaining({ cardId: 'b-art', to: GUEST, reason: 'Check the price' })])
    const path0 = '/api/room/artifacts/b-art/threads'
    expect((await r.send('POST', path0, r.asGuest('POST', path0), { body: 'Twelve, not ten' })).status).toBe(200)
    const back = '/api/room/handoffs/b-art/handback'
    expect(JSON.parse((await r.send('POST', back, r.asGuest('POST', back), { outcome: 'done' })).body)).toEqual({ ok: true })
    expect(handoffs.pending()).toEqual([])
    const read = await run('feedback_list', { artifact_id: id })
    expect((read.threads as Array<{ posts: Array<{ author: string; body: string }> }>)[0].posts[0]).toMatchObject({ author: GUEST, body: 'Twelve, not ten' })
  })

  it('refuses a member taken off the list, and the owner\'s own acts', async () => {
    const { r } = await handed()
    expect((await r.send('POST', '/api/room/artifacts/b-art/view', r.asGuest('POST', '/api/room/artifacts/b-art/view'), { version: 1 })).status).toBe(403)
    r.setGuests([])
    const back = '/api/room/handoffs/b-art/handback'
    expect((await r.send('POST', back, r.asGuest('POST', back), { outcome: 'done' })).status).toBe(401)
  })

  it('reads nothing once the room has ended', async () => {
    const { r } = await handed()
    const ended = room({ canvas: true, state: 'ended', artifacts: r.door.artifacts?.() ?? undefined })
    for (const route of ['/api/room/handoffs', '/api/room/artifacts/b-art']) {
      expect((await ended.send('GET', route, ended.asGuest('GET', route))).status).toBe(409)
    }
  })

  it('is carried by the relays, which hold a guest to the same table', () => {
    for (const route of ['api/room/handoffs', 'api/room/artifacts/b-art', 'api/room/artifacts/b-art/file?stream=1']) expect(relayLetsThrough('GET', route)).toBe(true)
    expect(relayLetsThrough('POST', 'api/room/handoffs/b-art/handback')).toBe(true)
    expect(relayLetsThrough('POST', 'api/artifacts/card/b-art/ask')).toBe(false)
  })
})
