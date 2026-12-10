// A ROOM'S MEMBER SEES THE ROOM AS THE OWNER'S APP DRAWS IT (owner 2026-12-10): on the console the
// sandbox is entered like a machine, but every request to it goes on the member's guest line
// (room-scope.ts): pass and proof added there, never a seal, a direct plane or a machine key, and
// only the routes a member may reach. The box asks the room's agent through the room; nothing is
// typed into a terminal. The room opens as the app only once its canvas answered one read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bareWindow } from './support/memory-storage'
import { configureMachineScope, enterMachine, resetMachineScopeForTests } from '../src/renderer/src/machine-scope'
import { planeFetch } from '../src/renderer/src/plane-fetch'
import { openEventSource } from '../src/renderer/src/rtc-plane'
import { RtcEventSource } from '../src/renderer/src/path/rtc-link'
import { resetDataPlane } from '../src/renderer/src/data-plane'
import { resetPlaneHealth } from '../src/renderer/src/plane-health'
import { enterRoomScope, leaveRoomScope, memberRoom, memberRoute, resetRoomScopeForTests, roomAsk, type RoomGuest } from '../src/renderer/src/room-scope'
import { askAsMember, askRoom } from '../src/renderer/src/prompt/member-ask'
import { probeRoomCanvas, resetRoomCanvasForTests, roomCanvasPlace, roomCanvasShown, roomRouter, ROOM_CANVAS_RETRY_MS } from '../src/renderer/src/console/room-canvas'
import * as sealPlane from '../src/renderer/src/path/seal-plane'
import type { MemberRoomRow } from '../src/shared/room-chat'

const ORIGIN = 'https://api.cookrew.dev'
const SANDBOX = 'ae7d6e56-0c05-43af-aeb6-3a05f93f22aa'
const OTHER = '11111111-1111-4111-8111-111111111111'
const BASE = `${ORIGIN}/api/m/${SANDBOX}`

const ROW: MemberRoomRow = {
  deviceId: SANDBOX,
  roomId: 'r'.repeat(22),
  owner: 'anvztor',
  workspace: 'main',
  state: 'open',
  role: 'member',
  members: [
    { username: 'anvztor', role: 'owner' },
    { username: 'irisyuan', role: 'member' }
  ]
}

const json = (status: number, body: unknown = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function guest(answer: (method: string, route: string) => Response | null = () => json(200)): RoomGuest & {
  fetch: ReturnType<typeof vi.fn>
  say: ReturnType<typeof vi.fn>
  refused: ReturnType<typeof vi.fn>
} {
  return {
    deviceId: SANDBOX,
    owner: 'anvztor',
    fetch: vi.fn(async (method: string, route: string) => answer(method, route)),
    say: vi.fn(async (text: string) => ({ ok: true as const, value: { id: 1, text } })),
    refused: vi.fn()
  } as never
}

beforeEach(() => {
  configureMachineScope({ relay: { origin: ORIGIN, session: () => 'account-session' } })
})

afterEach(() => {
  leaveRoomScope()
  resetRoomScopeForTests()
  resetMachineScopeForTests()
  resetRoomCanvasForTests()
  resetPlaneHealth()
  resetDataPlane()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a room-scoped request', () => {
  it('goes on the guest line with its method and route, never by fetch or the sealed session', async () => {
    const line = guest()
    const sealed = vi.spyOn(sealPlane, 'sealedFetchFor')
    const sent = vi.fn(async () => json(200))
    vi.stubGlobal('fetch', sent)
    enterRoomScope(line)
    enterMachine(SANDBOX)
    const response = await planeFetch(`${BASE}/api/workspace?seat=w1`, { headers: { authorization: 'Bearer not-for-a-room' } })
    expect(response.status).toBe(200)
    expect(line.fetch).toHaveBeenCalledTimes(1)
    expect(line.fetch.mock.calls[0].slice(0, 2)).toEqual(['GET', 'api/workspace'])
    expect(sent).not.toHaveBeenCalled()
    expect(sealed).not.toHaveBeenCalled()
  })

  it('carries a body as JSON text, the room’s ask among them', async () => {
    const line = guest()
    enterRoomScope(line)
    enterMachine(SANDBOX)
    await planeFetch(`${BASE}/api/room/messages?seat=w1`, { method: 'POST', body: JSON.stringify({ text: '@agent hi' }) })
    expect(line.fetch).toHaveBeenCalledWith('POST', 'api/room/messages', { body: '{"text":"@agent hi"}' })
  })

  it('answers a route no member may reach with the relay’s 404, and sends nothing: no keystroke leaves', async () => {
    const line = guest()
    const sent = vi.fn(async () => json(200))
    vi.stubGlobal('fetch', sent)
    enterRoomScope(line)
    enterMachine(SANDBOX)
    for (const [url, method] of [
      [`${BASE}/api/terminal/t1/raw`, 'POST'],
      [`${BASE}/api/terminal/t1/resize`, 'POST'],
      [`${BASE}/api/presets`, 'GET'],
      [`${BASE}/api/nodes/t1`, 'DELETE']
    ] as const) {
      expect((await planeFetch(url, { method, body: '{}' })).status).toBe(404)
    }
    expect(line.fetch).not.toHaveBeenCalled()
    expect(sent).not.toHaveBeenCalled()
  })

  it('a refusal with a fresh pass is the room’s word (403), said to whoever holds the room, never a re-pair 401', async () => {
    const line = guest(() => json(401, { error: 'unauthorized' }))
    enterRoomScope(line)
    enterMachine(SANDBOX)
    const response = await planeFetch(`${BASE}/api/workspace`)
    expect(response.status).toBe(403)
    expect(line.refused).toHaveBeenCalledTimes(1)
  })

  it('nothing answered is a failed fetch', async () => {
    enterRoomScope(guest(() => null))
    enterMachine(SANDBOX)
    await expect(planeFetch(`${BASE}/api/workspace`)).rejects.toBeInstanceOf(TypeError)
  })

  it('leaves a machine of the account exactly as it was: another machine in scope goes by the relay', async () => {
    const line = guest()
    const sealed = vi.spyOn(sealPlane, 'sealedFetchFor')
    const sent = vi.fn(async () => json(200))
    vi.stubGlobal('fetch', sent)
    enterRoomScope(line)
    enterMachine(OTHER)
    expect(memberRoom()).toBeNull()
    await planeFetch(`${ORIGIN}/api/m/${OTHER}/api/workspace`, { headers: { authorization: 'Bearer machine-key' } })
    expect(line.fetch).not.toHaveBeenCalled()
    // The machine's own ways are still asked (the sealed one first), as they always were.
    expect(sealed).toHaveBeenCalled()
    expect(sent).toHaveBeenCalledTimes(1)
    const [url, init] = sent.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${ORIGIN}/api/m`)
    expect(init.headers).toMatchObject({ authorization: 'Bearer machine-key', 'x-cookrew-session': 'account-session', 'x-cookrew-machine': OTHER })
  })

  it('ends with the room: left, the same URL goes the ordinary way', async () => {
    const line = guest()
    vi.stubGlobal('fetch', vi.fn(async () => json(200)))
    enterRoomScope(line)
    enterMachine(SANDBOX)
    leaveRoomScope(SANDBOX)
    await planeFetch(`${BASE}/api/workspace`)
    expect(line.fetch).not.toHaveBeenCalled()
  })
})

describe('a room-scoped event stream', () => {
  it('connects on the guest line, one request per connect, asking for an event stream', async () => {
    vi.stubGlobal('window', bareWindow())
    const frames = new TextEncoder().encode('data: {"kind":"snapshot"}\n\n')
    const line = guest(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(frames)
            }
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
    )
    enterRoomScope(line)
    enterMachine(SANDBOX)
    const source = openEventSource(`${BASE}/api/fleet/stream`)
    expect(source).toBeInstanceOf(RtcEventSource)
    const got = await new Promise<string>((resolve) => source.addEventListener('message', (event) => resolve((event as MessageEvent).data)))
    expect(got).toBe('{"kind":"snapshot"}')
    source.close()
    const again = openEventSource(`${BASE}/api/events?boot=abc&route=2`)
    await vi.waitFor(() => expect(line.fetch).toHaveBeenCalledTimes(2))
    again.close()
    expect(line.fetch.mock.calls[0][0]).toBe('GET')
    expect(line.fetch.mock.calls[0][1]).toBe('api/fleet/stream')
    expect(line.fetch.mock.calls[0][2]).toMatchObject({ accept: 'text/event-stream' })
    // The route schema is the owner's word: a member's stream carries the boot nonce alone.
    expect(line.fetch.mock.calls[1][1]).toBe('api/events?boot=abc')
  })
})

describe('a member’s routes', () => {
  it('drops the seat and the route schema, and nothing else makes a route a member’s', () => {
    expect(memberRoute('GET', 'api/events?route=2')).toBe('api/events')
    expect(memberRoute('GET', 'api/events?boot=n1&route=2&seat=w')).toBe('api/events?boot=n1')
    expect(memberRoute('GET', 'api/terminal/t1/stream?after=3&limit=50')).toBe('api/terminal/t1/stream?after=3&limit=50')
    expect(memberRoute('GET', 'api/events?board=1')).toBeNull()
    expect(memberRoute('POST', 'api/terminal/t1/raw')).toBeNull()
    expect(memberRoute('GET', 'api/agents')).toBeNull()
  })
})

describe('the member’s box', () => {
  it('asks the room’s agent, @agent named in front unless the words name it already', async () => {
    const line = guest()
    expect(askAsMember(line, 'fix the build', () => undefined)).toBe(true)
    expect(line.say).toHaveBeenCalledWith('@agent fix the build')
    expect(roomAsk('@agent look')).toBe('@agent look')
    expect(roomAsk('  please @Agent look ')).toBe('please @Agent look')
  })

  it('sends nothing for an empty box', () => {
    const line = guest()
    expect(askAsMember(line, '   ', () => undefined)).toBe(false)
    expect(line.say).not.toHaveBeenCalled()
  })

  it('says the room’s refusal for the box to show', async () => {
    const line = guest()
    line.say.mockResolvedValueOnce({ ok: false, error: 'removed' })
    expect(await askRoom(line, 'hi')).toMatch(/\S/)
    line.say.mockRejectedValueOnce(new Error('down'))
    expect(await askRoom(line, 'hi')).toMatch(/\S/)
    expect(await askRoom(line, 'hi')).toBeNull()
  })
})

describe('the room opening as the app', () => {
  it('only once its canvas answered one read', async () => {
    const answered = { guestFetch: vi.fn(async () => json(200)) }
    expect(await probeRoomCanvas(answered, ROW)).toBe(true)
    expect(answered.guestFetch).toHaveBeenCalledWith({ owner: 'anvztor', deviceId: SANDBOX }, 'GET', 'api/workspace')
    // An older relay or sandbox refuses the route: the member's page stays.
    expect(await probeRoomCanvas({ guestFetch: vi.fn(async () => json(404)) }, ROW)).toBe(false)
    expect(await probeRoomCanvas({ guestFetch: vi.fn(async () => null) }, ROW)).toBe(false)
    expect(await probeRoomCanvas({ guestFetch: vi.fn(() => Promise.reject(new Error('x'))) }, ROW)).toBe(false)
  })

  it('is drawn for the selected sandbox alone, and a room that turned the member away is held back a minute', () => {
    roomCanvasPlace.open(ROW)
    expect(roomCanvasShown(roomCanvasPlace.get(), SANDBOX.toUpperCase())).toBe(true)
    expect(roomCanvasShown(roomCanvasPlace.get(), OTHER)).toBe(false)
    expect(roomCanvasShown(roomCanvasPlace.get(), undefined)).toBe(false)
    roomCanvasPlace.close(SANDBOX, { hold: true, now: 1000 })
    expect(roomCanvasPlace.get()).toBeNull()
    expect(roomCanvasPlace.held(SANDBOX, 1000 + ROOM_CANVAS_RETRY_MS - 1)).toBe(true)
    expect(roomCanvasPlace.held(SANDBOX, 1000 + ROOM_CANVAS_RETRY_MS)).toBe(false)
  })

  it('opens on the room’s Agents view, and a step out of the sandbox leaves it', () => {
    const leave = vi.fn()
    const router = roomRouter(ROW, leave)
    expect(router.get()).toMatchObject({ kind: 'machine', machine: SANDBOX, workspace: 'main', side: 'agents', agent: null })
    router.go({ kind: 'machine', machine: SANDBOX, workspace: 'w1', agent: 'a1', side: 'agents' })
    expect(router.get()).toMatchObject({ workspace: 'w1', agent: 'a1' })
    expect(leave).not.toHaveBeenCalled()
    router.go({ kind: 'devices' } as never)
    expect(leave).toHaveBeenCalledTimes(1)
    router.go({ kind: 'machine', machine: OTHER, workspace: null, agent: null, side: 'agents' })
    expect(leave).toHaveBeenCalledTimes(2)
  })
})
