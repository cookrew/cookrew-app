// ONE RECORDER PER CARD, HOWEVER MANY PHONES WATCH (main/replica/replica-hub.ts).
import { describe, expect, it, vi } from 'vitest'
import { ReplicaHub, REPLICA_LINGER_MS } from '../src/main/replica/replica-hub'
import type { ReplicaCdp, ReplicaTap } from '../src/main/replica/replica-tap'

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
      input: vi.fn(async () => undefined)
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
const HELLO = JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844 })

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
    taps[0].emit(JSON.stringify({ k: 'hello', title: 'Report', vw: 390, vh: 844 }))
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
    taps[0].emit(JSON.stringify({ k: 'hello', title: 'Old', vw: 1, vh: 1 }))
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
      return { scroll: vi.fn(), checkpoint: vi.fn(), stop: vi.fn(async () => undefined), control, input: vi.fn(async () => undefined) }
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
