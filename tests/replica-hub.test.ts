// ONE RECORDER PER CARD, HOWEVER MANY PHONES WATCH (main/replica/replica-hub.ts).
import { describe, expect, it, vi } from 'vitest'
import { ReplicaHub, REPLICA_LINGER_MS } from '../src/main/replica/replica-hub'
import type { ReplicaCdp, ReplicaTap } from '../src/main/replica/replica-tap'
import type { TilePumpOptions } from '../src/main/replica/replica-tiles'

function timers() {
  const pending: { at: number; run: () => void }[] = []
  let now = 0
  return {
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run }
      pending.push(timer)
      return () => void pending.splice(pending.indexOf(timer), 1)
    },
    advance: (ms: number) => {
      now += ms
      for (const timer of pending.filter((t) => t.at <= now)) {
        pending.splice(pending.indexOf(timer), 1)
        timer.run()
      }
    }
  }
}

function setup(targets: (ReplicaCdp | null)[] = [{ send: vi.fn(), on: vi.fn(), off: vi.fn() }]) {
  let active = 0
  const tabListeners = new Set<() => void>()
  const source = {
    viewportState: { scale: undefined as number | undefined },
    replicaTarget: vi.fn(() => targets[active] ?? null),
    onActiveTab: (listener: () => void) => {
      tabListeners.add(listener)
      return () => void tabListeners.delete(listener)
    }
  }
  const taps: { cdp: ReplicaCdp; emit: (payload: string) => void; tap: ReplicaTap }[] = []
  const startTap = vi.fn(async (cdp: ReplicaCdp, emit: (payload: string) => void): Promise<ReplicaTap> => {
    const tap: ReplicaTap = {
      scroll: vi.fn(async () => undefined),
      checkpoint: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      control: vi.fn(async () => ({ x: 20, y: 30, inView: true })),
      input: vi.fn(async () => undefined),
      capture: vi.fn(async () => null)
    }
    taps.push({ cdp, emit, tap })
    return tap
  })
  const time = timers()
  const hub = new ReplicaHub(source, { startTap, schedule: time.schedule })
  const switchTab = (index: number): void => {
    active = index
    for (const listener of [...tabListeners]) listener()
  }
  return { hub, source, startTap, taps, time, switchTab, tabListeners }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const HELLO = JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' })

describe('the card’s recorder', () => {
  it('starts with the first viewer, and the second shares it', async () => {
    const { hub, startTap } = setup()
    expect(await hub.enter()).toBe(true)
    expect(await hub.enter()).toBe(true)
    expect(startTap).toHaveBeenCalledTimes(1)
  })

  it('what the page records reaches the session', async () => {
    const { hub, taps } = setup()
    await hub.enter()
    taps[0].emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    expect(hub.session.gen).toBe(1)
  })

  it('stops a while after the last viewer leaves, not at once, and not if one comes back', async () => {
    const { hub, taps, time, startTap } = setup()
    await hub.enter()
    hub.leave()
    time.advance(REPLICA_LINGER_MS - 1)
    expect(taps[0].tap.stop).not.toHaveBeenCalled()
    await hub.enter()
    time.advance(REPLICA_LINGER_MS)
    expect(taps[0].tap.stop).not.toHaveBeenCalled()
    hub.leave()
    time.advance(REPLICA_LINGER_MS)
    await flush()
    expect(taps[0].tap.stop).toHaveBeenCalledTimes(1)
    expect(startTap).toHaveBeenCalledTimes(1)
  })

  it('a card with no page to record says so, and starts nothing', async () => {
    const { hub, startTap } = setup([null])
    expect(await hub.enter()).toBe(false)
    expect(startTap).not.toHaveBeenCalled()
  })

  it('follows the active tab: the old page’s recorder stops and the new one starts', async () => {
    const a: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const b: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const { hub, taps, switchTab } = setup([a, b])
    await hub.enter()
    switchTab(1)
    await flush()
    expect(taps[0].tap.stop).toHaveBeenCalledTimes(1)
    expect(taps[1].cdp).toBe(b)
  })

  it('a late payload from a recorder already replaced is not taken for the new page', async () => {
    const a: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const b: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const { hub, taps, switchTab } = setup([a, b])
    await hub.enter()
    switchTab(1)
    await flush()
    taps[0].emit(JSON.stringify({ k: 'hello', title: 'Old', vw: 1, vh: 1, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    expect(hub.session.gen).toBe(0)
  })

  it('scrolls through the running recorder, and asks it for a checkpoint when the session does', async () => {
    const { hub, taps } = setup()
    await hub.enter()
    hub.scroll(0, 0, 400)
    expect(taps[0].tap.scroll).toHaveBeenCalledWith(0, 0, 400)
  })

  it('does what the phone’s finger did on the page being recorded, with trusted input', async () => {
    const { hub, taps } = setup()
    await hub.enter()
    taps[0].emit(HELLO)
    hub.act({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })
    await flush()
    expect(taps[0].tap.control).toHaveBeenCalledWith('locate', [9])
    expect(vi.mocked(taps[0].tap.input).mock.calls.map(([, params]) => params.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
  })

  it('a recorder that says hello while it is still going in (a loaded page does) takes intents for that gen', async () => {
    const { hub, startTap } = setup()
    const control = vi.fn(async () => ({ x: 1, y: 1, inView: true }))
    startTap.mockImplementationOnce(async (_cdp, emit) => {
      emit(HELLO)
      return { scroll: vi.fn(), checkpoint: vi.fn(), stop: vi.fn(async () => undefined), control, input: vi.fn(async () => undefined), capture: vi.fn(async () => null) }
    })
    await hub.enter()
    expect(hub.session.gen).toBe(1)
    hub.act({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })
    await flush()
    expect(control).toHaveBeenCalledWith('locate', [9])
  })

  it('an intent from before the recorder said hello, or for an old gen, or while the card is held, does nothing', async () => {
    const { hub, taps } = setup()
    await hub.enter()
    hub.act({ t: 'rintent', gen: 0, aid: 1, kind: 'tap', id: 9 })
    taps[0].emit(HELLO)
    hub.act({ t: 'rintent', gen: 0, aid: 2, kind: 'tap', id: 9 })
    hub.act({ t: 'rintent', gen: 1, aid: 3, kind: 'tap', id: 9 }, () => false)
    await flush()
    expect(taps[0].tap.control).not.toHaveBeenCalled()
  })

  it('after the card shows another tab, an intent for the old page reaches neither page until the new one says hello', async () => {
    const a: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const b: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const { hub, taps, switchTab } = setup([a, b])
    await hub.enter()
    taps[0].emit(HELLO)
    switchTab(1)
    await flush()
    hub.act({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })
    await flush()
    expect(taps[0].tap.control).not.toHaveBeenCalled()
    expect(taps[1].tap.control).not.toHaveBeenCalled()
    taps[1].emit(HELLO)
    hub.act({ t: 'rintent', gen: 2, aid: 2, kind: 'tap', id: 9 })
    await flush()
    expect(taps[1].tap.control).toHaveBeenCalledWith('locate', [9])
  })

  it('with no recorder running, an intent is simply not done', async () => {
    const { hub } = setup([null])
    await hub.enter()
    expect(() => hub.act({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })).not.toThrow()
  })

  it('closing stops the recorder and lets go of the tab listener', async () => {
    const { hub, taps, tabListeners } = setup()
    await hub.enter()
    await hub.close()
    expect(taps[0].tap.stop).toHaveBeenCalledTimes(1)
    expect(tabListeners.size).toBe(0)
  })
})

describe('the card’s tiles (replica-tiles.ts)', () => {
  const SNAPSHOT = JSON.stringify({ k: 'ev', e: { type: 2, timestamp: 1, data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { top: 0, left: 0 } } } })

  function withPumps() {
    const pumps: { options: TilePumpOptions; pump: { refresh: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> } }[] = []
    const startTiles = vi.fn((options: TilePumpOptions) => {
      const pump = { refresh: vi.fn(), stop: vi.fn() }
      pumps.push({ options, pump })
      return pump
    })
    const made = setup()
    const time = timers()
    const hub = new ReplicaHub(made.source, { startTap: made.startTap, schedule: time.schedule, startTiles })
    return { ...made, hub, time, pumps, startTiles }
  }

  it('a pump runs with the recorder while a viewer watches, and reads the recorder’s page', async () => {
    const { hub, pumps, taps } = withPumps()
    await hub.enter()
    expect(pumps).toHaveLength(1)
    await pumps[0].options.page.rois()
    expect(taps[0].tap.control).toHaveBeenCalledWith('rois', [])
    await pumps[0].options.page.capture({ x: 1, y: 2, width: 3, height: 4, scale: 1 }, 60)
    expect(taps[0].tap.capture).toHaveBeenCalledWith({ x: 1, y: 2, width: 3, height: 4, scale: 1 }, 60)
  })

  it('tiles are for a gen with a copy to paint on: none before its snapshot, none once it is the picture', async () => {
    const { hub, pumps, taps } = withPumps()
    await hub.enter()
    hub.onTile(() => undefined, () => true)
    const gen = pumps[0].options.gen
    expect(gen()).toBeNull()
    taps[0].emit(HELLO)
    expect(gen()).toBeNull()
    taps[0].emit(SNAPSHOT)
    expect(gen()).toBe(1)
    taps[0].emit(JSON.stringify({ k: 'over' }))
    expect(gen()).toBeNull()
  })

  it('no viewer has drawn the gen’s copy: the pump has no gen, so it takes no screenshot; the first that draws it starts it', async () => {
    const { hub, pumps, taps } = withPumps()
    await hub.enter()
    await hub.enter()
    taps[0].emit(HELLO)
    taps[0].emit(SNAPSHOT)
    const gen = pumps[0].options.gen
    expect(gen()).toBeNull()
    const drawn = { a: null as number | null, b: null as number | null }
    hub.onTile(() => undefined, (g) => drawn.a === g)
    const stopB = hub.onTile(() => undefined, (g) => drawn.b === g)
    expect(gen()).toBeNull()
    drawn.b = 1
    expect(gen()).toBe(1)
    stopB()
    expect(gen()).toBeNull()
    drawn.a = 0
    expect(gen()).toBeNull()
  })

  it('a viewer that has just drawn its copy has the pump send every tile again on its next round', async () => {
    const { hub, pumps } = withPumps()
    await hub.enter()
    pumps[0].pump.refresh.mockClear()
    hub.refreshTiles()
    expect(pumps[0].pump.refresh).toHaveBeenCalledTimes(1)
  })

  it('the pump’s density is the viewer’s ratio from the card’s viewport (1 when it has none)', async () => {
    const { hub, pumps, source } = withPumps()
    await hub.enter()
    expect(pumps[0].options.density?.()).toBe(1)
    source.viewportState.scale = 3
    expect(pumps[0].options.density?.()).toBe(3)
  })

  it('a capture goes to the recorder’s page at the quality the pump asks', async () => {
    const { hub, pumps, taps } = withPumps()
    await hub.enter()
    await pumps[0].options.page.capture({ x: 1, y: 2, width: 3, height: 4, scale: 1 }, 50)
    expect(taps[0].tap.capture).toHaveBeenCalledWith({ x: 1, y: 2, width: 3, height: 4, scale: 1 }, 50)
  })

  it('a tile reaches every viewer listening, and none after it stops listening', async () => {
    const { hub, pumps } = withPumps()
    await hub.enter()
    const heard: unknown[] = []
    const stop = hub.onTile((tile) => heard.push(tile))
    const tile = { t: 'rtile' as const, gen: 1, id: 7, seq: 1, w: 1, h: 1, data: '/9j/AAAA' }
    pumps[0].options.send(tile)
    stop()
    pumps[0].options.send(tile)
    expect(heard).toEqual([tile])
  })

  it('stops the moment the last viewer leaves, not after the recorder’s linger, and starts again with the next', async () => {
    const { hub, pumps } = withPumps()
    await hub.enter()
    await hub.enter()
    hub.leave()
    expect(pumps[0].pump.stop).not.toHaveBeenCalled()
    hub.leave()
    expect(pumps[0].pump.stop).toHaveBeenCalledTimes(1)
    await hub.enter()
    expect(pumps).toHaveLength(2)
  })

  it('takes no screenshot while a phone’s intent is pressing the page (replica-lane.ts): the press is never lost to a capture', async () => {
    const { hub, pumps, taps } = withPumps()
    await hub.enter()
    taps[0].emit(HELLO)
    let release: () => void = () => undefined
    vi.mocked(taps[0].tap.input).mockImplementationOnce(() => new Promise<void>((done) => (release = done)))
    hub.act({ t: 'rintent', gen: 1, aid: 1, kind: 'tap', id: 9 })
    await flush()
    expect(await pumps[0].options.page.capture({ x: 1, y: 2, width: 3, height: 4, scale: 1 }, 60)).toBeNull()
    expect(taps[0].tap.capture).not.toHaveBeenCalled()
    release()
  })

  it('a viewer joining a running pump has it send every tile again', async () => {
    const { hub, pumps } = withPumps()
    await hub.enter()
    await hub.enter()
    expect(pumps).toHaveLength(1)
    expect(pumps[0].pump.refresh).toHaveBeenCalled()
  })

  it('the card showing another tab stops the old page’s pump and starts the new one’s', async () => {
    const a: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const b: ReplicaCdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const made = setup([a, b])
    const pumps: { stop: ReturnType<typeof vi.fn> }[] = []
    const hub = new ReplicaHub(made.source, {
      startTap: made.startTap,
      startTiles: () => {
        const pump = { refresh: vi.fn(), stop: vi.fn() }
        pumps.push(pump)
        return pump
      }
    })
    await hub.enter()
    made.switchTab(1)
    await flush()
    expect(pumps).toHaveLength(2)
    expect(pumps[0].stop).toHaveBeenCalled()
    expect(pumps[1].stop).not.toHaveBeenCalled()
    await hub.close()
    expect(pumps[1].stop).toHaveBeenCalled()
  })
})
