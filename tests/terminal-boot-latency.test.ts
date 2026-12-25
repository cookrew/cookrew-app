import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BootLatency, type BootSample } from '../src/main/boot-latency'
import type { StatusObservation } from '../src/main/herdr-agent-status'
import { EventLog, type CookrewEvent } from '../src/main/event-log'
import { WorkspaceStore } from '../src/main/store'
import { FakeHerdr, feedOn } from './support/fake-herdr'

// terminal.booted — the metric wave 1 consciously SKIPPED (p95-p98 spec).
//
// It was skipped because the only ready signal then available was the
// fork-quiescence probe, whose 25s give-up would have entered the log as a real
// 25000ms sample. So the tests that matter here are not "does it emit" — they
// are the three ways it must stay SILENT:
//
//   reattach — an existing pane is handed back, never booted
//   timeout  — the window closes with no signal; drop the sample, invent nothing
//   exit     — the terminal died before the agent ever arrived
//
// A fabricated tail is worse than a missing metric, because the panel cannot
// tell them apart.

const SAMPLES = (latency: BootLatency): BootSample[] => {
  const seen: BootSample[] = []
  latency.on('booted', (sample: BootSample) => seen.push(sample))
  return seen
}

describe('a COLD spawn is timed from spawn to the agent being there', () => {
  afterEach(() => vi.useRealTimers())

  it('emits one sample carrying how long the boot took', () => {
    let clock = 1_000
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)

    latency.begin('cookrew_abc', 'term-1')
    clock += 1_840
    latency.ready('cookrew_abc')

    expect(samples).toEqual([{ terminalId: 'term-1', durationMs: 1_840 }])
  })

  it('reports a real, non-negative number for an instant boot', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    latency.ready('cookrew_abc')
    expect(samples).toHaveLength(1)
    expect(Number.isFinite(samples[0].durationMs)).toBe(true)
    expect(samples[0].durationMs).toBeGreaterThanOrEqual(0)
  })

  it('measures the BOOT: an agent that took 10× longer reports 10× longer', () => {
    let clock = 0
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)

    latency.begin('cookrew_fast', 'term-fast')
    clock += 600
    latency.ready('cookrew_fast')

    latency.begin('cookrew_slow', 'term-slow')
    clock += 6_000
    latency.ready('cookrew_slow')

    expect(samples.map((s) => s.durationMs)).toEqual([600, 6_000])
  })

  it('emits ONCE — later status churn is not a second boot', () => {
    // herdr pushes every transition, and a booted agent transitions constantly
    // (idle → working → idle on each turn). Only the first observation closes
    // the sample; the rest are somebody else's metric.
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    latency.ready('cookrew_abc')
    latency.ready('cookrew_abc')
    latency.ready('cookrew_abc')
    expect(samples).toHaveLength(1)
    expect(latency.pendingCount).toBe(0)
  })

  it('times each terminal independently when several boot at once', () => {
    let clock = 0
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)

    latency.begin('cookrew_a', 'term-a')
    clock += 100
    latency.begin('cookrew_b', 'term-b')
    clock += 400
    latency.ready('cookrew_b') // 400ms after ITS start
    clock += 100
    latency.ready('cookrew_a') // 600ms after ITS start

    expect(samples).toEqual([
      { terminalId: 'term-b', durationMs: 400 },
      { terminalId: 'term-a', durationMs: 600 }
    ])
  })
})

describe('a spawn nobody can judge yet — the backend says whether its pane is new', () => {
  afterEach(() => vi.useRealTimers())

  it('times a spawn whose pane the backend calls new, from the spawn and not from its word', () => {
    let clock = 5_000
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    clock += 700
    latency.paneFound('cookrew_abc', false)
    clock += 1_300
    latency.ready('cookrew_abc')

    expect(samples).toEqual([{ terminalId: 'term-1', durationMs: 2_000 }])
    expect(latency.pendingCount).toBe(0)
  })

  it('refuses a REATTACH: the pane existed, so its agent booted long ago', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    latency.paneFound('cookrew_abc', true)
    expect(latency.pendingCount).toBe(0)
    // Every status the feed then pushes for that pane must land nowhere.
    latency.ready('cookrew_abc')
    latency.ready('cookrew_abc')

    expect(samples).toEqual([])
  })

  it('drops the sample for a state reported before the backend\'s word: that pane was there already', () => {
    // The feed is re-subscribed at every spawn and announces what each pane it
    // covers is doing. For a pane that existed, that lands BEFORE the boot says
    // so; closing the sample on it would call an attach a boot of a few ms.
    let clock = 0
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    clock += 40
    latency.ready('cookrew_abc')
    expect(samples).toEqual([])
    expect(latency.pendingCount).toBe(0)

    // Whatever the backend says afterwards, and whatever the pane does next.
    latency.paneFound('cookrew_abc', false)
    clock += 9_000
    latency.ready('cookrew_abc')
    expect(samples).toEqual([])
    expect(latency.pendingCount).toBe(0)
  })

  it('drops a held sample when the backend never says, as any other timeout', () => {
    vi.useFakeTimers()
    const latency = new BootLatency({ timeoutMs: 15_000 })
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    vi.advanceTimersByTime(15_001)
    expect(latency.pendingCount).toBe(0)
    latency.paneFound('cookrew_abc', false)
    latency.ready('cookrew_abc')

    expect(samples).toEqual([])
  })

  it('keeps the window where it was: a pane found late is timed only inside it', () => {
    vi.useFakeTimers()
    const latency = new BootLatency({ timeoutMs: 15_000 })
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    vi.advanceTimersByTime(14_000)
    latency.paneFound('cookrew_abc', false)
    // The window opened at the spawn, not at the backend's word.
    vi.advanceTimersByTime(1_001)
    latency.ready('cookrew_abc')

    expect(samples).toEqual([])
  })

  it('leaves a sample dropped by an exit dropped, whatever the backend says after', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    latency.cancel('cookrew_abc')
    latency.paneFound('cookrew_abc', false)
    latency.ready('cookrew_abc')

    expect(samples).toEqual([])
    expect(latency.pendingCount).toBe(0)
  })

  it('drops a sample its caller called cold when the backend says the pane existed', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)

    latency.begin('cookrew_abc', 'term-1')
    latency.paneFound('cookrew_abc', true)
    latency.ready('cookrew_abc')

    expect(samples).toEqual([])
  })

  it('times the second spawn of a session killed and respawned in one breath', () => {
    let clock = 0
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)

    latency.spawned('cookrew_abc', 'term-1')
    latency.paneFound('cookrew_abc', false)
    clock += 9_000
    latency.spawned('cookrew_abc', 'term-1')
    // The earlier spawn's word is not this one's: the new sample is still held.
    clock += 100
    latency.paneFound('cookrew_abc', false)
    clock += 300
    latency.ready('cookrew_abc')

    expect(samples).toEqual([{ terminalId: 'term-1', durationMs: 400 }])
  })
})

describe('a REATTACH emits nothing', () => {
  it('ignores a ready signal for a session that was never begun', () => {
    // No sample stands for a pane that already existed (never opened, or
    // dropped at the backend's word). Every status the feed then pushes for
    // that pane — and it pushes many — must land nowhere.
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    latency.ready('cookrew_reattached')
    latency.ready('cookrew_reattached')
    expect(samples).toEqual([])
  })

  it('ignores panes belonging to other sessions entirely', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    latency.ready('cookrew_someone_else')
    expect(samples).toEqual([])
    expect(latency.pendingCount).toBe(1)
  })
})

describe('a TIMEOUT emits nothing — the failure this metric was skipped over', () => {
  afterEach(() => vi.useRealTimers())

  it('drops the sample instead of recording the window as a duration', () => {
    // The exact bug wave 1 refused to ship: a 25s give-up entering the log as a
    // 25000ms boot, manufacturing a P98 tail out of an absent signal.
    vi.useFakeTimers()
    const latency = new BootLatency({ timeoutMs: 15_000 })
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    vi.advanceTimersByTime(15_001)
    expect(samples).toEqual([])
    expect(latency.pendingCount).toBe(0)
  })

  it('stays silent for a ready signal that arrives AFTER the window closed', () => {
    // A pane whose detector only wakes when the user types would otherwise
    // report "time until a human interacted" as a boot latency.
    vi.useFakeTimers()
    const latency = new BootLatency({ timeoutMs: 15_000 })
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    vi.advanceTimersByTime(60_000)
    latency.ready('cookrew_abc')
    expect(samples).toEqual([])
  })

  it('still emits for a slow boot INSIDE the window', () => {
    vi.useFakeTimers()
    const latency = new BootLatency({ timeoutMs: 15_000 })
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    vi.advanceTimersByTime(14_000)
    latency.ready('cookrew_abc')
    expect(samples).toHaveLength(1)
    expect(samples[0].durationMs).toBeGreaterThanOrEqual(14_000)
  })

  it('does not hold the app open waiting for a boot', () => {
    // Unref'd: a pending sample must never be the reason Electron stays alive.
    vi.useFakeTimers()
    const unref = vi.fn()
    const spy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((() => ({ unref })) as unknown as typeof setTimeout)
    new BootLatency().begin('cookrew_abc', 'term-1')
    expect(unref).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('cancellation', () => {
  it('drops a pending sample when the terminal exits before it is ready', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    latency.cancel('cookrew_abc')
    latency.ready('cookrew_abc')
    expect(samples).toEqual([])
    expect(latency.pendingCount).toBe(0)
  })

  it('abandons the earlier sample when the same session boots again', () => {
    // Killed and respawned in one breath: the new pane's ready signal must not
    // resolve the dead pane's clock, which would report both boots as one.
    let clock = 0
    const latency = new BootLatency({ now: () => clock })
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    clock += 9_000
    latency.begin('cookrew_abc', 'term-1')
    clock += 300
    latency.ready('cookrew_abc')
    expect(samples).toEqual([{ terminalId: 'term-1', durationMs: 300 }])
  })

  it('cancelAll leaves nothing pending and emits nothing', () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    latency.begin('cookrew_a', 'term-a')
    latency.begin('cookrew_b', 'term-b')
    latency.cancelAll()
    expect(latency.pendingCount).toBe(0)
    latency.ready('cookrew_a')
    expect(samples).toEqual([])
  })

  it('never emits a duration a percentile would have to defend against', () => {
    // A clock that goes backwards (NTP step, injected nonsense) produces NO
    // event rather than a negative sample — the same discipline the store's
    // duration guard holds, one layer earlier.
    const clocks = [5_000, 1_000]
    const latency = new BootLatency({ now: () => clocks.shift() ?? 0 })
    const samples = SAMPLES(latency)
    latency.begin('cookrew_abc', 'term-1')
    latency.ready('cookrew_abc')
    expect(samples).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The ready signal itself: herdr's own agent state, as the feed says it.
// ---------------------------------------------------------------------------

/** A feed that has looked at a herdr with these panes; a pane with a status has an agent in that state. */
async function feedWith(panes: { paneId: string; label: string; status?: 'idle' | 'working' | 'blocked' | 'done' }[]) {
  const herdr = new FakeHerdr()
  for (const pane of panes) {
    herdr.pane(pane.paneId, pane.label)
    if (pane.status) herdr.say(pane.paneId, pane.status)
  }
  const rig = await feedOn(herdr)
  const seen: StatusObservation[] = []
  rig.feed.on('status', (o: StatusObservation) => seen.push(o))
  return { ...rig, seen }
}

describe('the feed ANNOUNCES a known state, keyed by session name', () => {
  it('announces a change', async () => {
    const { herdr, beat, seen, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    herdr.say('w1:p1', 'idle')
    await beat()
    expect(seen).toEqual([{ sessionName: 'cookrew_abc', status: 'idle' }])
    feed.stop()
  })

  it('announces what it finds at a refresh too — the look a spawn asks for', async () => {
    // A spawn asks the feed to look, and that look says every state it finds,
    // changed or not: a state said of a pane that was there before the spawn
    // is how the boot timer learns of a reattach.
    const { seen, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc', status: 'working' }])
    feed.refresh()
    await feed.whenLooked()
    expect(seen).toEqual([{ sessionName: 'cookrew_abc', status: 'working' }])
    feed.stop()
  })

  it('says nothing for `unknown` — a retraction is not a state', async () => {
    // herdr reports `unknown` for a pane it cannot read: a shell, or an agent
    // that has not painted yet. Treating it as ready would time the pane's
    // creation rather than the agent's arrival.
    const { herdr, beat, seen, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc', status: 'idle' }])
    herdr.say('w1:p1', 'unknown')
    await beat()
    expect(seen).toEqual([])
    feed.stop()
  })

  it('says nothing about panes Cookrew does not own', async () => {
    const { herdr, beat, seen, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    herdr.say('w1:p99', 'idle')
    await beat()
    expect(seen).toEqual([])
    feed.stop()
  })

  it('still serves the synchronous read turn-tracker depends on', async () => {
    // The announcement is additive; the cache this class exists for must not
    // have moved.
    const { herdr, beat, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    herdr.say('w1:p1', 'blocked')
    await beat()
    expect(feed.statusFor('cookrew_abc')).toBe('blocked')
    feed.stop()
  })

  it('any of herdr\'s four known states counts as "the agent is there"', async () => {
    // idle, working, blocked and done all mean the same thing to a boot timer:
    // herdr's detector found an agent, which it cannot do before one is
    // running. Narrowing to `idle` would miss every agent that boots straight
    // into work (a --resume that replays a turn).
    for (const status of ['idle', 'working', 'blocked', 'done'] as const) {
      const { herdr, beat, seen, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
      herdr.say('w1:p1', status)
      await beat()
      expect(seen).toEqual([{ sessionName: 'cookrew_abc', status }])
      feed.stop()
    }
  })
})

describe('feed → boot timer, wired as index.ts wires them', () => {
  afterEach(() => vi.useRealTimers())

  it('a cold pane\'s first known state closes its sample', async () => {
    vi.useFakeTimers()
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    const { herdr, beat, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    feed.on('status', ({ sessionName }: StatusObservation) => latency.ready(sessionName))

    latency.begin('cookrew_abc', 'term-1')
    vi.advanceTimersByTime(1_200)
    herdr.say('w1:p1', 'idle')
    await beat()

    expect(samples).toHaveLength(1)
    expect(samples[0]).toMatchObject({ terminalId: 'term-1' })
    expect(samples[0].durationMs).toBeGreaterThanOrEqual(1_200)
    feed.stop()
  })

  it('a reattached pane\'s state churn produces no samples at all', async () => {
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    const { herdr, beat, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_live' }])
    feed.on('status', ({ sessionName }: StatusObservation) => latency.ready(sessionName))

    for (const s of ['working', 'idle', 'working', 'idle'] as const) {
      herdr.say('w1:p1', s)
      await beat()
    }

    expect(samples).toEqual([])
    feed.stop()
  })

  it('a spawn onto a pane that was there produces none either, state first or word first', async () => {
    for (const order of ['state first', 'word first'] as const) {
      const latency = new BootLatency()
      const samples = SAMPLES(latency)
      const { herdr, beat, feed } = await feedWith([{ paneId: 'w1:p1', label: 'cookrew_live', status: 'idle' }])
      feed.on('status', ({ sessionName }: StatusObservation) => latency.ready(sessionName))

      latency.spawned('cookrew_live', 'term-1')
      if (order === 'word first') latency.paneFound('cookrew_live', true)
      // The spawn's own look: the pane was there, and so was its state.
      feed.refresh()
      await feed.whenLooked()
      if (order === 'state first') latency.paneFound('cookrew_live', true)
      for (const s of ['working', 'idle'] as const) {
        herdr.say('w1:p1', s)
        await beat()
      }

      expect(samples, order).toEqual([])
      expect(latency.pendingCount, order).toBe(0)
      feed.stop()
    }
  })

  it('a spawn that made its pane is closed by that pane\'s first known state', async () => {
    vi.useFakeTimers()
    const latency = new BootLatency()
    const samples = SAMPLES(latency)
    const { herdr, beat, feed } = await feedWith([{ paneId: 'w1:p0', label: 'cookrew_other', status: 'idle' }])
    feed.on('status', ({ sessionName }: StatusObservation) => latency.ready(sessionName))

    latency.spawned('cookrew_abc', 'term-1')
    // The spawn's own look finds no state for a pane that is not made yet.
    feed.refresh()
    await feed.whenLooked()
    vi.advanceTimersByTime(300)
    herdr.pane('w1:p1', 'cookrew_abc')
    latency.paneFound('cookrew_abc', false)
    vi.advanceTimersByTime(900)
    await beat()
    expect(samples).toEqual([])
    herdr.say('w1:p1', 'idle')
    await beat()

    expect(samples).toHaveLength(1)
    expect(samples[0]).toMatchObject({ terminalId: 'term-1' })
    expect(samples[0].durationMs).toBeGreaterThanOrEqual(1_200)
    feed.stop()
  })
})

// ---------------------------------------------------------------------------
// The store choke-point the emission rides, and the log it lands in.
// ---------------------------------------------------------------------------

function makeStore(): { store: WorkspaceStore; events: CookrewEvent[] } {
  const store = new WorkspaceStore(mkdtempSync(path.join(tmpdir(), 'cookrew-boot-')))
  const events: CookrewEvent[] = []
  store.on('op', (e: CookrewEvent) => events.push(e))
  return { store, events }
}

describe('terminal.booted enters the log through the store, as a timed event', () => {
  it('carries the duration, the terminal and the agent actor', () => {
    const { store, events } = makeStore()
    const latency = new BootLatency()
    latency.on('booted', ({ terminalId, durationMs }: BootSample) =>
      store.withOpContext({ actor: 'agent' }, () =>
        store.recordEvent('terminal.booted', terminalId, 'Forge', undefined, durationMs)
      )
    )
    latency.begin('cookrew_term-1', 'term-1')
    latency.ready('cookrew_term-1')

    const booted = events.find((e) => e.type === 'terminal.booted')
    expect(booted).toMatchObject({ entityId: 'term-1', entityName: 'Forge', actor: 'agent' })
    expect(booted?.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('never lands in the log at all when the boot timed out', () => {
    vi.useFakeTimers()
    const { store, events } = makeStore()
    const latency = new BootLatency({ timeoutMs: 15_000 })
    latency.on('booted', ({ terminalId, durationMs }: BootSample) =>
      store.recordEvent('terminal.booted', terminalId, 'Forge', undefined, durationMs)
    )
    latency.begin('cookrew_term-1', 'term-1')
    vi.advanceTimersByTime(20_000)
    latency.ready('cookrew_term-1')

    expect(events.filter((e) => e.type === 'terminal.booted')).toEqual([])
    vi.useRealTimers()
  })

  it('round-trips through the event log with its duration intact', () => {
    const log = new EventLog(
      path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-boot-log-')), 'events.jsonl')
    )
    log.append({
      type: 'terminal.booted',
      entityId: 'term-1',
      entityName: 'Forge',
      workspaceId: 'ws-1',
      workspaceName: 'Cookrew Dev',
      actor: 'agent',
      timestamp: 1_700_000_000_000,
      durationMs: 1_840
    })
    log.flush()
    expect(log.query({ type: 'terminal.booted' })[0].durationMs).toBe(1_840)
  })

  it('carries metadata only — no details string rides along', () => {
    // A boot event names a terminal and a number of milliseconds. Nothing the
    // agent said, and nothing it was asked, is any part of this sample.
    const { store, events } = makeStore()
    store.recordEvent('terminal.booted', 'term-1', 'Forge', undefined, 900)
    const booted = events.find((e) => e.type === 'terminal.booted')
    expect(booted && 'details' in booted).toBe(false)
    expect(Object.keys(booted ?? {}).sort()).toEqual([
      'actor',
      'durationMs',
      'entityId',
      'entityName',
      'timestamp',
      'type',
      'workspaceId',
      'workspaceName'
    ])
  })
})
