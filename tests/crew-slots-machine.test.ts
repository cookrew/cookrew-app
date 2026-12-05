// THE CREW'S ARRANGEMENT LIVES ON THE MACHINE (owner, 2026-12-05: option A of
// docs/crew-keys-order-2026-11-30). Each view kept its own swaps in localStorage,
// so the desktop and the console showed two arrangements and the keys walked
// a different order on each. The machine now swaps (store.ts · swapCrew) and the
// feed carries the swaps (FleetWorkspace.slots); every view lays the crew out
// from them (shared/crew-slots.ts · withSlots).
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { WorkspaceStore } from '../src/main/store'
import { buildFleet, type FleetInput } from '../src/main/fleet/build'
import { slotsAmong, slotsOf as readSlots, swapped, withSlots } from '../src/shared/crew-slots'
import type { CanvasNode, WorkspaceState } from '../src/shared/model'
import { fromFeed, setSwapAsk, slotsOf, subscribeSlots, swapSlots } from '../src/renderer/src/zoom/crew-slots'
import { terminal } from './fleet-fixture'

const agent = (id: string): CanvasNode =>
  ({ kind: 'terminal', id, name: id, position: { x: 0, y: 0 }, size: { width: 400, height: 300 }, preset: 'Claude Code', command: 'claude', cwd: tmpdir(), orch: false, role: null }) as CanvasNode

function storeWith(ids: string[]): { store: WorkspaceStore; ws: string } {
  const store = new WorkspaceStore(mkdtempSync(path.join(tmpdir(), 'cookrew-crewslots-')), { multiInstance: false })
  const ws = store.createWorkspace('Crew', tmpdir()).id
  for (const id of ids) store.addNodeToWorkspace(ws, agent(id))
  return { store, ws }
}

describe('the machine swaps', () => {
  it('two of a workspace’s agents, kept in its file, a parked workspace too', () => {
    const { store, ws } = storeWith(['a', 'b', 'c'])
    expect(store.isResident(ws)).toBe(false)
    expect(store.swapCrew(ws, 'a', 'c')).toEqual({ a: 'c', c: 'a' })
    const file = JSON.parse(readFileSync(path.join(store.baseDirForTests, 'workspaces', ws, 'workspace.json'), 'utf8')) as WorkspaceState
    expect(file.crewSlots).toEqual({ a: 'c', c: 'a' })
    expect(store.workspaceState(ws).crewSlots).toEqual({ a: 'c', c: 'a' })
  })

  it('from where they stand now, so two views swapping one after the other both land', () => {
    const { store, ws } = storeWith(['a', 'b', 'c'])
    store.swapCrew(ws, 'a', 'b')
    expect(store.swapCrew(ws, 'b', 'c')).toEqual(swapped(swapped({}, 'a', 'b'), 'b', 'c'))
  })

  it('swapped back is no swap at all: the field goes', () => {
    const { store, ws } = storeWith(['a', 'b'])
    store.swapCrew(ws, 'a', 'b')
    expect(store.swapCrew(ws, 'a', 'b')).toEqual({})
    expect('crewSlots' in store.workspaceState(ws)).toBe(false)
  })

  it('refuses what is not two agents of that workspace', () => {
    const { store, ws } = storeWith(['a', 'b'])
    expect(store.swapCrew(ws, 'a', 'nobody')).toBeNull()
    expect(store.swapCrew(ws, 'a', 'a')).toBeNull()
    expect(store.swapCrew('no-such-workspace', 'a', 'b')).toBeNull()
    expect(store.workspaceState(ws).crewSlots).toBeUndefined()
  })
})

describe('the feed', () => {
  const input = (state: WorkspaceState): FleetInput => ({
    workspaces: [{ meta: { id: 'w1', name: 'One', dir: '/work/x', dirs: ['/work/x'], icon: '' }, state }],
    focusedWorkspaceId: 'w1',
    live: new Map(),
    probe: new Map(),
    ledger: new Map(),
    tuning: () => null,
    harnessOf: () => 'shell',
    memory: new Map(),
    now: 0
  })
  const state = (crewSlots?: Record<string, string>): WorkspaceState => ({
    name: 'One', dir: '/work/x', dirs: ['/work/x'], connections: [],
    nodes: [terminal('a', 'Ada', ''), terminal('b', 'Bo', ''), terminal('c', 'Cy', '')],
    ...(crewSlots ? { crewSlots } : {})
  })

  it('carries a workspace’s swaps, only those of agents still there', () => {
    const row = buildFleet(input(state({ a: 'b', b: 'a', c: 'gone', gone: 'c' }))).workspaces[0]
    expect(row.slots).toEqual({ a: 'b', b: 'a' })
  })

  it('says nothing where nobody moved anyone, as a desktop before it did', () => {
    expect('slots' in buildFleet(input(state())).workspaces[0]).toBe(false)
  })
})

describe('the pure part', () => {
  it('lays a crew out by its swaps, one agent a place', () => {
    const at = { a: { x: 0 }, b: { x: 1 }, c: { x: 2 } }
    expect(withSlots(at, { a: 'c', c: 'a' })).toEqual({ a: { x: 2 }, b: { x: 1 }, c: { x: 0 } })
  })
  it('reads only string to string, never a swap with itself', () => {
    expect(readSlots({ a: 'b', b: 3, c: 'c', '': 'x' })).toEqual({ a: 'b' })
    expect(readSlots(['a'])).toEqual({})
    expect(slotsAmong({ a: 'b', b: 'a', c: 'd' }, new Set(['a', 'b', 'c']))).toEqual({ a: 'b', b: 'a' })
  })
})

describe('a view', () => {
  it('lays out the machine’s swaps, and a drop asks the machine, showing at once', async () => {
    fromFeed('w-view', { a: 'b', b: 'a' })
    expect(slotsOf('w-view')).toEqual({ a: 'b', b: 'a' })
    const asked: string[][] = []
    setSwapAsk(async (ws, a, b) => {
      asked.push([ws, a, b])
      return { slots: {} }
    })
    swapSlots('w-view', 'a', 'b')
    expect(slotsOf('w-view')).toEqual({})
    expect(asked).toEqual([['w-view', 'a', 'b']])
    setSwapAsk(null)
  })

  it('puts back what was when the machine refuses', async () => {
    fromFeed('w-refused', {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    setSwapAsk(() => Promise.reject(new Error('offline')))
    swapSlots('w-refused', 'a', 'b')
    expect(slotsOf('w-refused')).toEqual({ a: 'b', b: 'a' })
    await new Promise((r) => setTimeout(r, 0))
    expect(slotsOf('w-refused')).toEqual({})
    setSwapAsk(null)
    err.mockRestore()
  })

  it('tells its readers only when the machine’s swaps changed', () => {
    let told = 0
    const off = subscribeSlots(() => told++)
    fromFeed('w-quiet', { a: 'b', b: 'a' })
    fromFeed('w-quiet', { b: 'a', a: 'b' })
    off()
    expect(told).toBe(1)
  })
})

describe('POST /api/workspaces/:id/crew-swap (every view: the Go app, the console, a phone)', () => {
  const PAIRING = 'pairing-token-123'
  const WALL = 'wall-token-456'
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })
  const start = async (store: WorkspaceStore): Promise<number> => {
    const deps = { pairingToken: PAIRING, wallToken: WALL, store } as unknown as MobileApiDeps
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
      void handleMobileApi(request, response, url, deps).then((handled) => {
        if (!handled) response.writeHead(404).end()
      })
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return (server.address() as net.AddressInfo).port
  }
  const post = async (port: number, p: string, token: string, body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${p}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : {} }
  }

  it('swaps on the machine and answers the swaps as they now stand', async () => {
    const { store, ws } = storeWith(['a', 'b', 'c'])
    const port = await start(store)
    expect(await post(port, `/api/workspaces/${ws}/crew-swap`, PAIRING, { a: 'a', b: 'c' })).toEqual({ status: 200, body: { slots: { a: 'c', c: 'a' } } })
    expect(store.workspaceState(ws).crewSlots).toEqual({ a: 'c', c: 'a' })
  })

  it('refuses what is not two of its agents, and a body that is not one, as a 400', async () => {
    const { store, ws } = storeWith(['a', 'b'])
    const port = await start(store)
    expect((await post(port, `/api/workspaces/${ws}/crew-swap`, PAIRING, { a: 'a', b: 'zz' })).status).toBe(400)
    expect((await post(port, `/api/workspaces/${ws}/crew-swap`, PAIRING, null)).status).toBe(400)
  })

  it('the read-only wall token may not move anyone', async () => {
    const { store, ws } = storeWith(['a', 'b'])
    const port = await start(store)
    expect((await post(port, `/api/workspaces/${ws}/crew-swap`, WALL, { a: 'a', b: 'b' })).status).toBe(401)
    expect(store.workspaceState(ws).crewSlots).toBeUndefined()
  })
})
