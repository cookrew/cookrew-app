// ONE PHONE WATCHING A CARD'S REPLICA (main/replica/replica-viewer.ts): order, backlog, resync, scroll intents.
import { describe, expect, it, vi } from 'vitest'
import { ReplicaViewer, REPLICA_SCROLL_MS, clampScroll } from '../src/main/replica/replica-viewer'
import { REPLICA_QUEUE_MAX, type ReplicaDown } from '../src/shared/replica-wire'

/** A session as the viewer sees it: a gen, a replay, and live messages pushed by hand. */
function fakeSession(gen = 3) {
  const listeners = new Set<(message: ReplicaDown) => void>()
  const replay: ReplicaDown[] = [
    { t: 'rhello', v: 1, gen, title: 'Report', vw: 390, vh: 844 },
    { t: 'rsnap', gen, part: 0, parts: 1, data: '[]' },
    { t: 'rmut', gen, seq: 1, ops: '[]' }
  ]
  return {
    gen,
    replay: () => replay,
    subscribe: (listener: (message: ReplicaDown) => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    push: (message: ReplicaDown) => {
      for (const listener of listeners) listener(message)
    },
    listeners
  }
}

/** A line that is ready until told otherwise, and remembers what it sent. */
function fakeLine() {
  const sent: ReplicaDown[] = []
  let ready = true
  let waiting: (() => void) | null = null
  return {
    sent,
    line: {
      send: (text: string) => void sent.push(JSON.parse(text) as ReplicaDown),
      ready: () => ready,
      onceReady: (callback: () => void) => {
        waiting = callback
      }
    },
    block: () => {
      ready = false
    },
    drain: () => {
      ready = true
      const callback = waiting
      waiting = null
      callback?.()
    }
  }
}

/** A clock and timers moved by hand. */
function clock() {
  let now = 1_000
  const timers: { at: number; run: () => void }[] = []
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => void timers.splice(timers.indexOf(timer), 1)
    },
    advance: (ms: number) => {
      now += ms
      for (const timer of timers.filter((t) => t.at <= now)) {
        timers.splice(timers.indexOf(timer), 1)
        timer.run()
      }
    }
  }
}

function viewer(options: { maySteer?: () => boolean; gen?: number; tellsNative?: boolean } = {}) {
  const session = fakeSession(options.gen)
  const line = fakeLine()
  const time = clock()
  const scroll = vi.fn()
  const act = vi.fn()
  const onNative = vi.fn()
  const v = new ReplicaViewer(line.line, session, {
    scroll,
    act,
    maySteer: options.maySteer ?? (() => true),
    now: time.now,
    schedule: time.schedule,
    onNative,
    ...(options.tellsNative === undefined ? {} : { tellsNative: options.tellsNative })
  })
  return { v, session, line, time, scroll, act, onNative }
}

describe('what a phone is sent', () => {
  it('the latest gen from its start, then each change as it happens, in order', () => {
    const { v, session, line } = viewer()
    v.start()
    session.push({ t: 'rmut', gen: 3, seq: 2, ops: '[]' })
    expect(line.sent.map((m) => m.t)).toEqual(['rhello', 'rsnap', 'rmut', 'rmut'])
  })

  it('holds what a busy line cannot take, and sends it in order once it drains', () => {
    const { v, session, line } = viewer()
    line.block()
    v.start()
    session.push({ t: 'rmut', gen: 3, seq: 2, ops: '[]' })
    expect(line.sent).toHaveLength(0)
    line.drain()
    expect(line.sent.map((m) => (m.t === 'rmut' ? m.seq : m.t))).toEqual(['rhello', 'rsnap', 1, 2])
  })

  it('a phone more than REPLICA_QUEUE_MAX changes behind starts again from the snapshot instead', () => {
    const { v, session, line } = viewer()
    v.start()
    line.block()
    for (let seq = 2; seq < REPLICA_QUEUE_MAX + 10; seq += 1) session.push({ t: 'rmut', gen: 3, seq, ops: '[]' })
    line.drain()
    const sent = line.sent.slice(3)
    expect(sent[0]).toMatchObject({ t: 'rhello', gen: 3 })
    expect(sent.length).toBeLessThan(REPLICA_QUEUE_MAX)
  })

  it('asked to resync, sends the latest gen from its start again', () => {
    const { v, line } = viewer()
    v.start()
    v.handle({ t: 'rresync', gen: 3, have: 0 })
    expect(line.sent.map((m) => m.t)).toEqual(['rhello', 'rsnap', 'rmut', 'rhello', 'rsnap', 'rmut'])
  })

  it('once closed, sends nothing more and stops listening', () => {
    const { v, session, line } = viewer()
    v.start()
    v.close()
    session.push({ t: 'rmut', gen: 3, seq: 2, ops: '[]' })
    expect(line.sent).toHaveLength(3)
    expect(session.listeners.size).toBe(0)
  })
})

describe('the phone scrolling', () => {
  it('scrolls the card, clamped to the page (never negative)', () => {
    const { v, scroll } = viewer()
    v.start()
    v.handle({ t: 'rscroll', gen: 3, id: 0, x: -40, y: 812 })
    expect(scroll).toHaveBeenCalledWith(0, 0, 812)
  })

  it('ignores a scroll meant for an older document, a malformed one, and one from a viewer that may not steer', () => {
    const stale = viewer()
    stale.v.start()
    stale.v.handle({ t: 'rscroll', gen: 2, id: 0, x: 0, y: 100 })
    stale.v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 'far' })
    stale.v.handle('rscroll')
    expect(stale.scroll).not.toHaveBeenCalled()
    const held = viewer({ maySteer: () => false })
    held.v.start()
    held.v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 100 })
    expect(held.scroll).not.toHaveBeenCalled()
  })

  it('applies at most one scroll per REPLICA_SCROLL_MS, always the newest', () => {
    const { v, scroll, time } = viewer()
    v.start()
    v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 10 })
    v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 20 })
    v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 30 })
    expect(scroll.mock.calls).toEqual([[0, 0, 10]])
    time.advance(REPLICA_SCROLL_MS)
    expect(scroll.mock.calls).toEqual([[0, 0, 10], [0, 0, 30]])
    time.advance(REPLICA_SCROLL_MS * 4)
    expect(scroll).toHaveBeenCalledTimes(2)
  })

  it('a scroll still waiting when the viewer closes is dropped', () => {
    const { v, scroll, time } = viewer()
    v.start()
    v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 10 })
    v.handle({ t: 'rscroll', gen: 3, id: 0, x: 0, y: 20 })
    v.close()
    time.advance(REPLICA_SCROLL_MS)
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})

describe('the phone acting on the page', () => {
  it('hands an intent for the current document to the card, once per action id', () => {
    const { v, act } = viewer()
    v.start()
    const tap = { t: 'rintent', gen: 3, aid: 1, kind: 'tap', id: 9 }
    v.handle(tap)
    v.handle(tap)
    expect(act).toHaveBeenCalledTimes(1)
    expect(act).toHaveBeenCalledWith(tap)
  })

  it('drops an intent for an older document and a malformed one', () => {
    const { v, act } = viewer()
    v.start()
    v.handle({ t: 'rintent', gen: 2, aid: 1, kind: 'tap', id: 9 })
    v.handle({ t: 'rintent', gen: 3, aid: 2, kind: 'key', id: 9, value: 'KeyA' })
    v.handle({ t: 'rintent', gen: 3, aid: 3, kind: 'press', id: 9 })
    expect(act).not.toHaveBeenCalled()
  })

  it('while the viewer may not steer the card (an agent holds it) no intent reaches it, and is not remembered as done', () => {
    let steer = false
    const { v, act } = viewer({ maySteer: () => steer })
    v.start()
    const tap = { t: 'rintent', gen: 3, aid: 1, kind: 'tap', id: 9 }
    v.handle(tap)
    expect(act).not.toHaveBeenCalled()
    steer = true
    v.handle(tap)
    expect(act).toHaveBeenCalledTimes(1)
  })
})

describe('clampScroll', () => {
  it('holds a page-relative position at zero or more, as whole pixels', () => {
    expect(clampScroll({ t: 'rscroll', gen: 1, id: 7, x: -1, y: -9 })).toEqual({ id: 7, x: 0, y: 0 })
    expect(clampScroll({ t: 'rscroll', gen: 1, id: 0, x: 12, y: 9_999_999 })).toEqual({ id: 0, x: 12, y: 9_999_999 })
  })
})

describe('tiles: the newest picture of each node, beside the gen and never queued behind it', () => {
  const tile = (id: number, seq: number, gen = 3) => ({ t: 'rtile' as const, gen, id, seq, w: 10, h: 10, data: '/9j/AAAA' })

  it('goes at once on a line that is free', () => {
    const { v, line } = viewer()
    v.start()
    v.tile(tile(7, 1))
    expect(line.sent.at(-1)).toEqual(tile(7, 1))
  })

  it('on a busy line only the newest of each node waits, and goes after the gen’s own messages once it drains', () => {
    const { v, session, line } = viewer()
    line.block()
    v.start()
    v.tile(tile(7, 1))
    v.tile(tile(7, 2))
    v.tile(tile(9, 3))
    session.push({ t: 'rmut', gen: 3, seq: 2, ops: '[]' })
    line.drain()
    expect(line.sent.map((m) => (m.t === 'rtile' ? `tile ${m.id}/${m.seq}` : m.t))).toEqual(['rhello', 'rsnap', 'rmut', 'rmut', 'tile 7/2', 'tile 9/3'])
  })

  it('a tile of another gen is not sent, nor one still waiting when the gen moves on', () => {
    const { v, line, session } = viewer()
    v.start()
    v.tile(tile(7, 1, 2))
    expect(line.sent.some((m) => m.t === 'rtile')).toBe(false)
    line.block()
    v.tile(tile(7, 1, 3))
    session.gen = 4
    line.drain()
    expect(line.sent.some((m) => m.t === 'rtile')).toBe(false)
  })

  it('nothing after the viewer closes', () => {
    const { v, line } = viewer()
    v.start()
    v.close()
    v.tile(tile(7, 1))
    expect(line.sent.some((m) => m.t === 'rtile')).toBe(false)
  })
})

describe('tiles only once this phone has drawn the copy (rnative), and never one it already has', () => {
  const tile = (id: number, seq: number, data = '/9j/AAAA', gen = 3, w = 10) => ({ t: 'rtile' as const, gen, id, seq, w, h: 10, data })
  const tilesSent = (sent: readonly ReplicaDown[]): string[] => sent.flatMap((m) => (m.t === 'rtile' ? [`${m.id}/${m.seq}`] : []))

  it('a phone that says when it draws gets no tile before it says so for the gen on screen, and says so once', () => {
    const { v, line, onNative } = viewer({ tellsNative: true })
    v.start()
    expect(v.drawn(3)).toBe(false)
    v.tile(tile(7, 1))
    v.handle({ t: 'rnative', gen: 2 })
    v.tile(tile(7, 2, '/9j/BBBB'))
    expect(tilesSent(line.sent)).toEqual([])
    expect(onNative).not.toHaveBeenCalled()
    v.handle({ t: 'rnative', gen: 3 })
    expect(v.drawn(3)).toBe(true)
    expect(onNative).toHaveBeenCalledTimes(1)
    v.tile(tile(7, 3, '/9j/CCCC'))
    expect(tilesSent(line.sent)).toEqual(['7/3'])
  })

  it('says it drew even while an agent holds the card: drawing is not steering', () => {
    const { v, onNative } = viewer({ tellsNative: true, maySteer: () => false })
    v.start()
    v.handle({ t: 'rnative', gen: 3 })
    expect(v.drawn(3)).toBe(true)
    expect(onNative).toHaveBeenCalledTimes(1)
  })

  it('an old phone, which never says it, has its copy drawn as far as tiles go (as before)', () => {
    const { v, line } = viewer()
    v.start()
    expect(v.drawn(3)).toBe(true)
    v.tile(tile(7, 1))
    expect(tilesSent(line.sent)).toEqual(['7/1'])
  })

  it('a tile whose size and picture this phone already has is not sent again; a changed one is', () => {
    const { v, line } = viewer()
    v.start()
    v.tile(tile(7, 1))
    v.tile(tile(7, 2))
    v.tile(tile(7, 3, '/9j/BBBB'))
    v.tile(tile(7, 4, '/9j/BBBB', 3, 20))
    v.tile(tile(9, 5))
    expect(tilesSent(line.sent)).toEqual(['7/1', '7/3', '7/4', '9/5'])
  })

  it('a picture that changed and changed back while the line was busy is not sent: the phone already has it', () => {
    const { v, line } = viewer()
    v.start()
    v.tile(tile(7, 1))
    line.block()
    v.tile(tile(7, 2, '/9j/BBBB'))
    v.tile(tile(7, 3))
    line.drain()
    expect(tilesSent(line.sent)).toEqual(['7/1'])
  })

  it('a new gen is a new copy: its first picture goes even if the bytes are the old gen’s', () => {
    const { v, line, session } = viewer()
    v.start()
    v.tile(tile(7, 1))
    session.gen = 4
    v.tile(tile(7, 1, '/9j/AAAA', 4))
    expect(tilesSent(line.sent)).toEqual(['7/1', '7/1'])
  })
})
