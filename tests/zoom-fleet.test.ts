// THE ZOOM NAVIGATOR'S DEVICES, renderer side: this desktop from its own
// fleet feed (or, without one, its workspace list by name), the account's
// other desktops from the registry, joined per machine. Every name invented.
import type { MachineScope } from '../src/renderer/src/machine-scope'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { machineOutdated } from '../src/shared/machine-version'
import type { FleetAgent, FleetEvent, FleetSnapshot, FleetWorkspace } from '../src/shared/fleet'
import type { AccountMachine, AccountMachines } from '../src/shared/zoom-fleet'
import type { WorkspaceList } from '../src/shared/model'
import { composeFleet, createZoomFleetStore, devicesInSightAt, LOCAL_MACHINE_ID, REMOTE_AWAY_MS, REMOTE_BACKGROUND_MS, REMOTE_READ_MS, type FleetApi, type Sight } from '../src/renderer/src/zoom/use-zoom-fleet'
import { relayAccountMachines } from '../src/renderer/src/relay-machines'
import { PROFILE } from './fleet-fixture'

const ME = '0f8f1c2e-1111-4222-8333-944445555666'
const OTHER = '1a2b3c4d-aaaa-4bbb-8ccc-ddddeeeeffff'

const agent = (id: string, phase: FleetAgent['phase'], extra: Partial<FleetAgent> = {}): FleetAgent => ({
  id,
  name: id,
  harness: 'claude',
  model: null,
  orch: false,
  phase,
  phaseSource: 'live',
  phaseSince: null,
  task: null,
  reply: null,
  turns: 0,
  attachments: [],
  ...extra
})

const workspace = (id: string, agents: FleetAgent[], state: FleetWorkspace['state'] = 'background'): FleetWorkspace => ({
  id,
  name: `ws ${id}`,
  icon: null,
  traits: ['code'],
  state,
  agents,
  loose: [{ id: `${id}-n`, kind: 'note', title: 'loose note', shared: false }],
  counts: { agents: agents.length, notes: 2, browsers: 1 }
})

const snapshot = (rev: number, workspaces: FleetWorkspace[] = [workspace('w1', [agent('a1', 'waiting'), agent('a2', 'thinking')], 'focused'), workspace('w2', [agent('a3', 'idle')])]): FleetSnapshot => ({
  v: 1,
  rev,
  at: 1_000,
  machine: { name: 'Studio', appVersion: '0.3.1', profile: PROFILE },
  focusedWorkspaceId: 'w1',
  workspaces
})

const machine = (id: string, name: string, current: boolean, extra: Partial<AccountMachine> = {}): AccountMachine => ({
  id,
  name,
  online: !current,
  lastSeenAt: 5,
  appVersion: '0.3.0',
  profile: null,
  workspaces: [{ id: 'r1', name: 'remote ws' }],
  current,
  ...extra
})

describe('composeFleet', () => {
  it('seats this desktop from its feed: workspaces, agents, attachments and counts', () => {
    const [local] = composeFleet({ snapshot: snapshot(1), link: 'live', list: null, name: null, account: null })
    expect(local).toMatchObject({ id: LOCAL_MACHINE_ID, name: 'Studio', local: true, online: true, detail: 'live', focusedWorkspaceId: 'w1', appVersion: '0.3.1', profile: PROFILE })
    expect(local.workspaces.map((w) => [w.id, w.focused, w.live, w.agents.length, w.loose.length])).toEqual([
      ['w1', true, true, 2, 1],
      ['w2', false, true, 1, 1]
    ])
    expect(local.workspaces[0].counts).toEqual({ agents: 2, notes: 2, browsers: 1, waiting: 1, working: 1 })
    expect(local.counts).toEqual({ agents: 3, notes: 4, browsers: 2, waiting: 1, working: 1 })
  })

  it('puts this desktop first under its registry id, and lists the others by name with counts unknown', () => {
    const account: AccountMachines = { ok: true, machines: [machine(OTHER, 'Laptop', false), machine(ME, 'Studio (registry)', true, { profile: PROFILE })] }
    const machines = composeFleet({ snapshot: snapshot(1), link: 'live', list: null, name: null, account })
    expect(machines.map((m) => [m.id, m.local, m.detail])).toEqual([
      [ME, true, 'live'],
      [OTHER, false, 'listed']
    ])
    const other = machines[1]
    expect(other).toMatchObject({ name: 'Laptop', online: true, lastSeenAt: 5, counts: null, focusedWorkspaceId: null })
    // Another Mac's agents are not readable from here: names only, never zeros.
    expect(other.workspaces).toEqual([{ id: 'r1', name: 'remote ws', icon: null, traits: [], focused: false, live: false, agents: [], loose: [], counts: null, newest: null }])
  })

  it('reads another machine of the account live once this one holds its key: its own feed, not names', () => {
    const account: AccountMachines = { ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Solis-Core', false)] }
    const machines = composeFleet({ snapshot: snapshot(1), link: 'live', list: null, name: null, account, remote: { [OTHER]: snapshot(4) } })
    const other = machines[1]
    expect(other).toMatchObject({ id: OTHER, local: false, detail: 'live', online: true })
    expect(other.counts).toEqual({ agents: 3, notes: 4, browsers: 2, waiting: 1, working: 1 })
    expect(other.workspaces.map((w) => [w.id, w.live, w.agents.length])).toEqual([
      ['w1', true, 2],
      ['w2', true, 1]
    ])
  })

  it('a machine that answers in a shape this one cannot read is drawn by name, and the rest stand', () => {
    const account: AccountMachines = { ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Solis-Core', false)] }
    const broken = { machine: { name: 'Solis-Core' }, workspaces: [{ id: 'w1', name: 'x' }], at: 1 } as unknown as FleetSnapshot
    const machines = composeFleet({ snapshot: snapshot(1), link: 'live', list: null, name: null, account, remote: { [OTHER]: broken } })
    expect(machines.map((m) => [m.id, m.detail])).toEqual([
      [ME, 'live'],
      [OTHER, 'listed']
    ])
  })

  it('names this desktop from its workspace list while the feed is out, or where there is none', () => {
    const list: WorkspaceList = { workspaces: [{ id: 'w1', name: 'cookrew' } as WorkspaceList['workspaces'][number], { id: 'w2', name: 'home' } as WorkspaceList['workspaces'][number]], activeId: 'w2' }
    const [local] = composeFleet({ snapshot: null, link: 'none', list, name: 'Studio.local', account: null })
    expect(local).toMatchObject({ name: 'Studio.local', detail: 'listed', focusedWorkspaceId: 'w2', counts: null })
    expect(local.workspaces.map((w) => [w.name, w.focused, w.live, w.counts])).toEqual([
      ['cookrew', false, false, null],
      ['home', true, false, null]
    ])
    expect(composeFleet({ snapshot: null, link: 'connecting', list, name: null, account: null })[0]).toMatchObject({ name: 'This desktop', detail: 'connecting' })
  })

  it('falls back to the registry’s own names for this desktop when nothing local has answered', () => {
    const account: AccountMachines = { ok: true, machines: [machine(ME, 'Studio', true)] }
    const [local] = composeFleet({ snapshot: null, link: 'connecting', list: null, name: null, account })
    expect(local).toMatchObject({ id: ME, name: 'Studio', workspaces: [{ id: 'r1', live: false }] })
  })
})

/** A fake bridge: the feed's subscriber and refusal are kept so a test can drive them. */
const fakeApi = (options: { feed?: boolean; machines?: () => Promise<AccountMachines>; list?: () => Promise<WorkspaceList>; read?: (id: string) => Promise<unknown> } = {}) => {
  const feed = {
    cb: null as ((event: FleetEvent) => void) | null,
    refused: null as (() => void) | null,
    opens: 0,
    releases: 0
  }
  const api: FleetApi = {
    subscribeZoomFleet:
      options.feed === false
        ? undefined
        : (cb, refused) => {
            feed.opens += 1
            feed.cb = cb
            feed.refused = refused ?? null
            return () => {
              feed.releases += 1
              feed.cb = null
            }
          },
    zoomFleetMachines: options.machines ?? (async () => ({ ok: false, reason: 'signed-out' })),
    listWorkspaces: options.list ?? (async () => ({ workspaces: [], activeId: '' })),
    machineName: async () => 'Studio.local',
    ...(options.read ? { machineFleetOf: options.read as FleetApi['machineFleetOf'] } : {})
  }
  return { api, feed }
}

const fakeSight = () => {
  let hidden = false
  let changed = null as (() => void) | null
  const sight: Sight = {
    hidden: () => hidden,
    watch: (cb) => {
      changed = cb
      return () => {
        changed = null
      }
    }
  }
  return { sight, set: (next: boolean) => ((hidden = next), changed?.()) }
}

describe('the zoom fleet store', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is loading until the feed and the account answer, then live', async () => {
    const { api, feed } = fakeApi({ machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] }) })
    const store = createZoomFleetStore(() => api)
    const seen = vi.fn()
    store.subscribe(seen)
    expect(store.get()).toMatchObject({ loading: true, error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().loading).toBe(true)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    const fleet = store.get()
    expect(fleet.loading).toBe(false)
    expect(fleet.machines.map((m) => [m.name, m.detail])).toEqual([
      ['Studio', 'live'],
      ['Laptop', 'listed']
    ])
    expect(seen).toHaveBeenCalled()
  })

  it('reads the account’s other machines that are online and new enough, and asks an old or unread-version one nothing', async () => {
    const OLD = '33333333-3333-4333-8333-333333333333'
    const UNKNOWN = '44444444-4444-4444-8444-444444444444'
    const AWAY = '55555555-5555-4555-8555-555555555555'
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({
      read,
      machines: async () => ({
        ok: true,
        machines: [
          machine(ME, 'Studio', true, { appVersion: '0.6.0' }),
          machine(OTHER, 'Laptop', false, { appVersion: '0.6.0' }),
          machine(OLD, 'Attic', false, { appVersion: '0.5.8' }),
          machine(UNKNOWN, 'Shed', false, { appVersion: null }),
          machine(AWAY, 'Road', false, { appVersion: '0.6.0', online: false })
        ]
      })
    })
    // As the console makes it: with its version floor.
    const store = createZoomFleetStore(() => api, { readable: (row) => !machineOutdated(row.appVersion) })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(read.mock.calls.map(([id]) => id)).toEqual([OTHER])
    const drawn = Object.fromEntries(store.get().machines.map((m) => [m.id, m.detail]))
    expect(drawn[OTHER]).toBe('live')
    expect(drawn[OLD]).toBe('listed')
    expect(drawn[UNKNOWN]).toBe('listed')

    // As the desktop app makes it: no floor, every machine that is online is read, as before.
    read.mockClear()
    const desktop = createZoomFleetStore(() => api)
    desktop.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(read.mock.calls.map(([id]) => id).sort()).toEqual([OTHER, OLD, UNKNOWN].sort())
  })

  it('reads the other machines only while they are drawn: at once on the way to the Devices stop, not at all deeper in (bytes 0.6.2)', async () => {
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({ read, machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] }) })
    let atDevices = false
    let changed = null as (() => void) | null
    const store = createZoomFleetStore(() => api, {
      remoteWanted: {
        now: () => atDevices,
        watch: (cb) => {
          changed = cb
          return () => void (changed = null)
        }
      }
    })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    // Deep in this machine for a minute: the other machine is drawn nowhere, and asked nothing.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).not.toHaveBeenCalled()
    // Out to the Devices stop: read at once, then on the clock.
    atDevices = true
    changed?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS * 3)
    expect(read).toHaveBeenCalledTimes(4)
    expect(store.get().machines.find((m) => m.id === OTHER)?.detail).toBe('live')
    // Back in: the clock stops; what was read is still drawn when the Devices stop comes back.
    atDevices = false
    changed?.()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(4)
    expect(store.get().machines.find((m) => m.id === OTHER)?.detail).toBe('live')
  })

  it('reads the other machines slowly while the HITL bar wants them, at the Devices pace while drawn, and not while hidden (phase 6)', async () => {
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({ read, machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] }) })
    const { sight, set: setHidden } = fakeSight()
    const flag = () => {
      let on = false
      let changed = null as (() => void) | null
      return {
        want: { now: () => on, watch: (cb: () => void) => ((changed = cb), () => void (changed = null)) },
        set: (next: boolean) => ((on = next), changed?.())
      }
    }
    const devices = flag()
    const bar = flag()
    const store = createZoomFleetStore(() => api, { sight, remoteWanted: devices.want, remoteBackground: bar.want })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).not.toHaveBeenCalled()
    // The bar mounted: read at once, then every REMOTE_BACKGROUND_MS.
    bar.set(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(REMOTE_BACKGROUND_MS * 2)
    expect(read).toHaveBeenCalledTimes(3)
    // Out to the Devices stop too: the faster pace, at once.
    devices.set(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS * 2)
    expect(read).toHaveBeenCalledTimes(6)
    // Back from the Devices stop: the slow pace again, with no extra read on the way down.
    devices.set(false)
    await vi.advanceTimersByTimeAsync(REMOTE_BACKGROUND_MS - 1)
    expect(read).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(7)
    // Hidden: nothing; seen again: at once.
    setHidden(true)
    await vi.advanceTimersByTimeAsync(REMOTE_BACKGROUND_MS * 4)
    expect(read).toHaveBeenCalledTimes(7)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(8)
    // The bar unmounted: the clock stops.
    bar.set(false)
    await vi.advanceTimersByTimeAsync(REMOTE_BACKGROUND_MS * 4)
    expect(read).toHaveBeenCalledTimes(8)
  })

  it('out of sight, the other machines are still read, slower, while this desktop would notify of them', async () => {
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({ read, machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] }) })
    const { sight, set: setHidden } = fakeSight()
    let away = true
    let awayChanged = null as (() => void) | null
    const on = { now: () => true, watch: () => () => undefined }
    const store = createZoomFleetStore(() => api, {
      sight,
      remoteWanted: { now: () => false, watch: () => () => undefined },
      remoteBackground: on,
      remoteAway: { now: () => away, watch: (cb) => ((awayChanged = cb), () => void (awayChanged = null)) }
    })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    const seen = read.mock.calls.length
    // Hidden: no extra read on the way down, then one every REMOTE_AWAY_MS.
    setHidden(true)
    await vi.advanceTimersByTimeAsync(REMOTE_AWAY_MS - 1)
    expect(read).toHaveBeenCalledTimes(seen)
    await vi.advanceTimersByTimeAsync(1 + REMOTE_AWAY_MS)
    expect(read).toHaveBeenCalledTimes(seen + 2)
    // Notifications turned off: nothing is read out of sight.
    away = false
    awayChanged?.()
    await vi.advanceTimersByTimeAsync(REMOTE_AWAY_MS * 4)
    expect(read).toHaveBeenCalledTimes(seen + 2)
    // Seen again: at once, at the bar's pace.
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(seen + 3)
  })

  it('names the other machines read, the same object until a read or the account changes (the bar does not redraw per poll)', async () => {
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({ read, machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] }) })
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    expect(store.remoteReads().machines).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    const first = store.remoteReads()
    expect(first.machines.map((m) => [m.id, m.name])).toEqual([[OTHER, 'Laptop']])
    expect(first.machines[0].snapshot.rev).toBe(4)
    // A local delta and an unchanged remote read: the same object.
    feed.cb?.({ type: 'focus', rev: 2, workspaceId: null })
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS * 2)
    expect(store.remoteReads()).toBe(first)
    read.mockImplementation(async () => snapshot(5))
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS)
    expect(store.remoteReads()).not.toBe(first)
    // A machine that stops answering is no longer read: nothing of it stays.
    read.mockImplementation(async () => null as unknown as ReturnType<typeof snapshot>)
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS)
    expect(store.remoteReads().machines).toEqual([])
  })

  it('lets go of a machine gone offline or unreadable: none of its rows stay for the bar, read or not (phase 6)', async () => {
    let online = true
    let readable = true
    let drawn = true
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({ read, machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false, { online })] }) })
    const store = createZoomFleetStore(() => api, {
      refreshMs: 10_000,
      readable: () => readable,
      remoteWanted: { now: () => drawn, watch: () => () => undefined }
    })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.remoteReads().machines.map((m) => m.id)).toEqual([OTHER])
    // The last other machine goes offline while it is read: what it said last is let go of.
    online = false
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.remoteReads().machines).toEqual([])
    expect(store.get().machines.find((m) => m.id === OTHER)?.detail).toBe('listed')
    // Back, read again; then too old for the floor while nothing reads it: not named for the bar either.
    online = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.remoteReads().machines.map((m) => m.id)).toEqual([OTHER])
    drawn = false
    readable = false
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.remoteReads().machines).toEqual([])
  })

  it('says after each read of the other machines which answered: the HITL log reads ride that clock (phase 6)', async () => {
    const read = vi.fn(async (_id: string) => snapshot(4))
    const { api, feed } = fakeApi({ read, machines: async () => ({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] }) })
    const store = createZoomFleetStore(() => api)
    const rounds: string[][] = []
    const off = store.onRemoteRound((ids) => void rounds.push([...ids]))
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(rounds).toEqual([[OTHER]])
    // An unchanged answer is still a round: the log may have moved though the fleet did not.
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS)
    expect(rounds).toEqual([[OTHER], [OTHER]])
    read.mockImplementation(async () => null as unknown as ReturnType<typeof snapshot>)
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS)
    expect(rounds.at(-1)).toEqual([])
    off()
    await vi.advanceTimersByTimeAsync(REMOTE_READ_MS)
    expect(rounds).toHaveLength(3)
  })

  it('the page’s own store reads the other machines only on the Devices side of the path (bytes 0.6.2)', () => {
    const source = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'zoom', 'use-zoom-fleet.ts'), 'utf8')
    expect(source).toContain('remoteWanted: devicesInSight')
    expect(devicesInSightAt(-2)).toBe(true)
    expect(devicesInSightAt(-1.4)).toBe(true)
    expect(devicesInSightAt(-1)).toBe(false)
    expect(devicesInSightAt(2)).toBe(false)
  })

  it('the page’s own store applies the floor on the console and nowhere else', () => {
    const source = readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'zoom', 'use-zoom-fleet.ts'), 'utf8')
    expect(source).toContain('readable: (row) => !scopeNeedsMachine() || !machineOutdated(row.appVersion)')
  })

  it('lets go of the machine it read as "this one" when another is entered, and reads the next', async () => {
    let asked = 0
    const { api, feed } = fakeApi({
      machines: async () => {
        asked += 1
        return { ok: true, machines: [machine(ME, 'Studio', asked === 1), machine(OTHER, 'Laptop', asked !== 1)] }
      }
    })
    const store = createZoomFleetStore(() => api)
    const seen = vi.fn()
    store.subscribe(seen)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    expect(store.get().machines[0]).toMatchObject({ name: 'Studio', local: true, detail: 'live' })
    const opened = feed.opens

    store.turn()
    // The feed is closed, not left feeding the page the last machine's deltas.
    expect(feed.releases).toBe(1)
    expect(feed.cb).toBeNull()
    expect(store.get().machines.some((m) => m.local && m.detail === 'live')).toBe(false)
    expect(seen).toHaveBeenCalled()

    store.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(feed.opens).toBe(opened + 1)
    // The account is asked again: which row is "this one" has changed.
    expect(asked).toBe(2)
    // The next machine's own feed says who it is.
    const first = snapshot(1)
    feed.cb?.({ type: 'snapshot', snapshot: { ...first, machine: { ...first.machine, name: 'Laptop' } } })
    expect(store.get().machines[0]).toMatchObject({ id: OTHER, name: 'Laptop', local: true, detail: 'live' })
    // And the one that was "this machine" is now one of the account's others.
    expect(store.get().machines.slice(1).map((m) => [m.id, m.local])).toEqual([[ME, false]])
  })

  it('does not take an account answer that was asked for the last machine and landed after the turn', async () => {
    const answers: ((answer: AccountMachines) => void)[] = []
    const { api, feed } = fakeApi({ machines: () => new Promise<AccountMachines>((resolve) => void answers.push(resolve)) })
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toHaveLength(1)

    store.turn()
    store.resume()
    await vi.advanceTimersByTimeAsync(0)
    // The next machine's question is put at once, not held behind the last one's.
    expect(answers).toHaveLength(2)
    // The last machine's answer names itself as "this one": late, it is nobody's.
    answers[0]({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().machines.map((m) => m.id)).toEqual([LOCAL_MACHINE_ID])
    answers[1]({ ok: true, machines: [machine(ME, 'Studio', false), machine(OTHER, 'Laptop', true)] })
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    expect(store.get().machines.map((m) => [m.id, m.local])).toEqual([[OTHER, true], [ME, false]])
  })

  it('keeps no row saying which machine is "this one" across the turn: the next machine’s feed is never filed under the last one’s id', async () => {
    let asked = 0
    const later: ((answer: AccountMachines) => void)[] = []
    const { api, feed } = fakeApi({
      machines: () => {
        asked += 1
        if (asked === 1) return Promise.resolve({ ok: true, machines: [machine(ME, 'Studio', true), machine(OTHER, 'Laptop', false)] })
        return new Promise<AccountMachines>((resolve) => void later.push(resolve))
      }
    })
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    expect(store.get().machines[0]).toMatchObject({ id: ME, local: true })

    store.turn()
    store.resume()
    await vi.advanceTimersByTimeAsync(0)
    // The next machine's feed answers before the account does.
    const first = snapshot(1)
    feed.cb?.({ type: 'snapshot', snapshot: { ...first, machine: { ...first.machine, name: 'Laptop' } } })
    const local = store.get().machines[0]
    expect(local).toMatchObject({ name: 'Laptop', local: true })
    expect(local.id).not.toBe(ME)
  })

  it('does not file a list or a name read of the last machine as the next one’s', async () => {
    const lists: ((list: WorkspaceList) => void)[] = []
    const { api } = fakeApi({ feed: false, list: () => new Promise<WorkspaceList>((resolve) => void lists.push(resolve)) })
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(lists.length).toBeGreaterThan(0)
    const asked = lists.length

    store.turn()
    store.resume()
    await vi.advanceTimersByTimeAsync(0)
    for (const answer of lists.slice(0, asked)) answer({ workspaces: [{ id: 'w-of-last', name: 'Last machine’s work' } as never], activeId: 'w-of-last' })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().machines[0].workspaces).toEqual([])
    expect(lists.length).toBeGreaterThan(asked)
  })

  it('is loading again for the next machine, for its own grace', async () => {
    const { api, feed } = fakeApi({ machines: () => new Promise(() => undefined) })
    const store = createZoomFleetStore(() => api, { graceMs: 2_500 })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(store.get().loading).toBe(false)
    store.turn()
    store.resume()
    expect(store.get().loading).toBe(true)
    await vi.advanceTimersByTimeAsync(2_499)
    expect(store.get().loading).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get().loading).toBe(false)
    void feed
  })

  it('stops saying it is loading after the grace even when no machine is read next (the console back at its devices)', async () => {
    const { api } = fakeApi({ machines: () => new Promise(() => undefined) })
    const store = createZoomFleetStore(() => api, { graceMs: 2_500 })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(3_000)
    store.turn()
    expect(store.get().loading).toBe(true)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(store.get().loading).toBe(false)
  })

  it('an api that refuses to be asked (nobody in scope) is no answer, and nothing is thrown at the page', async () => {
    const refusing = (): never => {
      throw new Error('no machine is in scope')
    }
    const api: FleetApi = { subscribeZoomFleet: refusing, listWorkspaces: refusing, machineName: refusing, zoomFleetMachines: async () => ({ ok: true, machines: [] }) }
    const store = createZoomFleetStore(() => api)
    const rejected = vi.fn()
    process.on('unhandledRejection', rejected)
    expect(() => store.subscribe(() => undefined)).not.toThrow()
    await vi.advanceTimersByTimeAsync(3_000)
    process.off('unhandledRejection', rejected)
    expect(rejected).not.toHaveBeenCalled()
    expect(store.get().loading).toBe(false)
  })

  it('reads nothing on resume while nobody is looking', async () => {
    const { api, feed } = fakeApi()
    const store = createZoomFleetStore(() => api)
    store.turn()
    store.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(feed.opens).toBe(0)
  })

  it('folds deltas, and reopens on a gap so the next frame is a snapshot', async () => {
    const { api, feed } = fakeApi()
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    feed.cb?.({ type: 'agent', rev: 2, workspaceId: 'w2', agent: agent('a3', 'waiting') })
    expect(store.get().machines[0].workspaces[1].counts?.waiting).toBe(1)
    feed.cb?.({ type: 'focus', rev: 9, workspaceId: 'w2' })
    expect(feed.releases).toBe(1)
    expect(feed.opens).toBe(2)
    // The last good fleet stays on screen while the feed reopens.
    expect(store.get().machines[0]).toMatchObject({ detail: 'connecting', focusedWorkspaceId: 'w1' })
    feed.cb?.({ type: 'snapshot', snapshot: { ...snapshot(10), focusedWorkspaceId: 'w2' } })
    expect(store.get().machines[0]).toMatchObject({ detail: 'live', focusedWorkspaceId: 'w2' })
  })

  it('asks again, later and later, when the desktop refuses the feed (its service is not up yet)', async () => {
    const { api, feed } = fakeApi()
    const store = createZoomFleetStore(() => api, { retryMs: 1_000 })
    store.subscribe(() => undefined)
    feed.refused?.()
    expect(feed.opens).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(feed.opens).toBe(2)
    feed.refused?.()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(feed.opens).toBe(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(feed.opens).toBe(3)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    expect(store.get().machines[0].detail).toBe('live')
  })

  it('without a feed, shows this desktop by its workspace list, and is not an error', async () => {
    const { api } = fakeApi({ feed: false, list: async () => ({ workspaces: [{ id: 'w1', name: 'cookrew' } as WorkspaceList['workspaces'][number]], activeId: 'w1' }) })
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get()).toMatchObject({ loading: false, error: null })
    expect(store.get().machines[0]).toMatchObject({ name: 'Studio.local', detail: 'listed', workspaces: [{ name: 'cookrew', focused: true }] })
  })

  it('says so when this desktop cannot be read at all', async () => {
    const { api } = fakeApi({ feed: false, list: async () => Promise.reject(new Error('down')) })
    const store = createZoomFleetStore(() => api)
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().error).toBe('This desktop’s workspaces could not be read.')
    expect(store.get().machines).toHaveLength(1)
  })

  it('reports an account that could not be asked, but not one that is signed out', async () => {
    const refusing = fakeApi({ machines: async () => ({ ok: false, reason: 'offline' }) })
    const store = createZoomFleetStore(() => refusing.api)
    store.subscribe(() => undefined)
    refusing.feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get().error).toBe('Your other devices could not be listed: cookrew.dev did not answer.')
    expect(store.get().machines).toHaveLength(1)

    const signedOut = fakeApi()
    const quiet = createZoomFleetStore(() => signedOut.api)
    quiet.subscribe(() => undefined)
    signedOut.feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    expect(quiet.get()).toMatchObject({ error: null, loading: false })
  })

  it('stops loading after the grace even when nothing answers', async () => {
    const { api } = fakeApi({ machines: () => new Promise(() => undefined) })
    const store = createZoomFleetStore(() => api, { graceMs: 2_500 })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(2_499)
    expect(store.get().loading).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get().loading).toBe(false)
  })

  it('asks the account again on its clock, and keeps the same fleet when nothing changed', async () => {
    const machines = vi.fn(async (): Promise<AccountMachines> => ({ ok: true, machines: [machine(OTHER, 'Laptop', false)] }))
    const { api, feed } = fakeApi({ machines })
    const store = createZoomFleetStore(() => api, { refreshMs: 60_000 })
    store.subscribe(() => undefined)
    feed.cb?.({ type: 'snapshot', snapshot: snapshot(1) })
    await vi.advanceTimersByTimeAsync(0)
    const before = store.get()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(machines).toHaveBeenCalledTimes(2)
    expect(store.get()).toBe(before)
  })

  it('closes the feed and stops asking while the window is out of sight', async () => {
    const machines = vi.fn(async (): Promise<AccountMachines> => ({ ok: false, reason: 'signed-out' }))
    const { api, feed } = fakeApi({ machines })
    const { sight, set } = fakeSight()
    const store = createZoomFleetStore(() => api, { sight, refreshMs: 60_000 })
    store.subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    set(true)
    expect(feed.releases).toBe(1)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(machines).toHaveBeenCalledTimes(1)
    set(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(feed.opens).toBe(2)
    expect(machines).toHaveBeenCalledTimes(2)
  })

  it('survives StrictMode’s mount-unmount-mount without redialling, and lets go after the last reader', async () => {
    const { api, feed } = fakeApi()
    const store = createZoomFleetStore(() => api, { stopGraceMs: 1_000 })
    const off = store.subscribe(() => undefined)
    off()
    store.subscribe(() => undefined)()
    await vi.advanceTimersByTimeAsync(999)
    expect(feed.opens).toBe(1)
    expect(feed.releases).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(feed.releases).toBe(1)
  })
})

describe('relayAccountMachines (the console, from the registry)', () => {
  const API = 'https://api.cookrew.dev'
  const scopeWith = (machineId: string | null, session: string | null = 'account-session'): MachineScope => ({
    machineId,
    relay: { origin: API, session: () => session },
    slug: ''
  })

  it('reads the account’s machines from the API host with the session as a bearer, and no cookie', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([{ id: ME, name: 'Studio', workspaces: [] }, { id: OTHER, name: 'Laptop', workspaces: [] }]), { status: 200 }))
    const answer = await relayAccountMachines(scopeWith(ME), fetchImpl)
    expect(fetchImpl).toHaveBeenCalledWith(`${API}/v2/me/desktops`, {
      mode: 'cors',
      credentials: 'omit',
      // No cache mode: 'no-store' would cost a preflight on every read (latency 0.6.1, data-plane.ts).
      headers: { authorization: 'Bearer account-session' }
    })
    expect(answer.ok && answer.machines.map((m) => [m.name, m.current])).toEqual([['Studio', true], ['Laptop', false]])
  })

  it('a reader that may take a recent answer gets the last one asked for, and the registry is asked once (bytes 0.6.2)', async () => {
    const answer = (): Response => new Response(JSON.stringify([{ id: ME, name: 'Studio' }]), { status: 200 })
    const fetchImpl = vi.fn(async () => answer())
    let at = 1_000_000
    const now = (): number => at
    // The console's Devices list asks for it fresh every minute…
    await relayAccountMachines(scopeWith(null), fetchImpl, { now })
    // …and the zoom store, asked a few seconds later, takes that answer instead of asking again.
    at += 20_000
    const reused = await relayAccountMachines(scopeWith(ME), fetchImpl, { now, maxAgeMs: 65_000 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    // Read for ITS machine in scope: the same rows, "this one" marked by the reader's scope.
    expect(reused.ok && reused.machines.map((m) => m.current)).toEqual([true])
    // Past the age it asks; another session never takes this one's answer.
    at += 60_000
    await relayAccountMachines(scopeWith(ME), fetchImpl, { now, maxAgeMs: 65_000 })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    await relayAccountMachines(scopeWith(ME, 'another-session'), fetchImpl, { now, maxAgeMs: 65_000 })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('marks none as current at the Devices level, where no machine is in scope', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([{ id: ME, name: 'Studio' }, { id: OTHER, name: 'Laptop' }]), { status: 200 }))
    const answer = await relayAccountMachines(scopeWith(null), fetchImpl)
    // The rows a console session gets carry no workspace names at all: they are read as none.
    expect(answer.ok && answer.machines.map((m) => [m.name, m.current, m.workspaces])).toEqual([['Studio', false, []], ['Laptop', false, []]])
  })

  it('does not ask from a page a machine serves itself: no account there', async () => {
    const fetchImpl = vi.fn()
    expect(await relayAccountMachines({ machineId: null, relay: null, slug: '' }, fetchImpl)).toEqual({ ok: false, reason: 'unavailable' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not ask signed out: there is no session to send', async () => {
    const fetchImpl = vi.fn()
    expect(await relayAccountMachines(scopeWith(ME, null), fetchImpl)).toEqual({ ok: false, reason: 'signed-out' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('names a refusal, a dropped network and a body it cannot read', async () => {
    const scope = scopeWith(ME)
    expect(await relayAccountMachines(scope, async () => new Response('{}', { status: 401 }))).toEqual({ ok: false, reason: 'signed-out' })
    expect(await relayAccountMachines(scope, async () => new Response('{}', { status: 500 }))).toEqual({ ok: false, reason: 'refused' })
    expect(await relayAccountMachines(scope, async () => Promise.reject(new TypeError('Load failed')))).toEqual({ ok: false, reason: 'offline' })
    expect(await relayAccountMachines(scope, async () => new Response('not json', { status: 200 }))).toEqual({ ok: false, reason: 'malformed' })
  })
})

// Owner 2026-11-02 (the draft's device stop): each workspace's newest browser,
// beside its stack. The feed names it; a desktop older than that field gives
// the last browser it lists.
describe("a workspace's newest browser", () => {
  const attachment = (id: string, kind: 'note' | 'browser') => ({ id, kind, title: id, host: kind === 'browser' ? `${id}.dev/` : null, shared: false })
  const snapshot = (ws: Record<string, unknown>) => ({
    v: 1, rev: 1, at: 0, focusedWorkspaceId: 'w1',
    machine: { name: 'Mac', appVersion: null, profile: { kind: 'laptop', model: null, label: null, vendor: null, os: 'darwin', osVersion: null, arch: 'arm64', cpus: null, memoryGb: null, evidence: [] } },
    workspaces: [{ id: 'w1', name: 'One', icon: null, state: 'focused', agents: [], loose: [], counts: { agents: 0, notes: 0, browsers: 0 }, ...ws }]
  })
  it('is the one the feed names', async () => {
    const { composeFleet } = await import('../src/renderer/src/zoom/use-zoom-fleet')
    const fleet = composeFleet({ snapshot: snapshot({ newest: attachment('fresh', 'browser'), loose: [attachment('old', 'browser')] }) } as never)
    expect(fleet[0].workspaces[0].newest?.id).toBe('fresh')
  })
  it('is the last browser listed when the feed names none, and none for notes only', async () => {
    const { composeFleet } = await import('../src/renderer/src/zoom/use-zoom-fleet')
    expect(composeFleet({ snapshot: snapshot({ loose: [attachment('a', 'browser'), attachment('b', 'browser'), attachment('n', 'note')] }) } as never)[0].workspaces[0].newest?.id).toBe('b')
    expect(composeFleet({ snapshot: snapshot({ loose: [attachment('n', 'note')] }) } as never)[0].workspaces[0].newest).toBeNull()
  })
})
