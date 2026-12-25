// A TURN'S START LINE, ASKED BESIDE THE MAIN THREAD (turn-tracker.ts ·
// anchorTurn): the exact reading that used to be a child process waited for at
// every turn's start. Unknown until the answer, exact once it comes, and never
// the answer of a turn that is no longer the newest.
import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TurnTracker } from '../src/main/turn-tracker'
import type { PtySession } from '../src/main/pty'

class FakeSession extends EventEmitter {
  terminalId = 'term-1'
  command = ''
  full = ''
  idle = 0
  /** Each ask beside the main thread, answered by the test. */
  asks: Array<(line: number | null) => void> = []
  fails: Array<(error: Error) => void> = []
  waited = 0

  fullText(): string {
    return this.full
  }

  viewportText(): string {
    return this.full
  }

  idleFor(): number {
    return this.idle
  }

  scrollAnchor(): number | null {
    this.waited += 1
    return 7
  }

  scrollAnchorSoon(): Promise<number | null> | null {
    return new Promise((resolve, reject) => {
      this.asks.push(resolve)
      this.fails.push(reject)
    })
  }
}

function makeTracker(): { tracker: TurnTracker; session: FakeSession } {
  const tracker = new TurnTracker(async () => null, null)
  const session = new FakeSession()
  tracker.track(session as unknown as PtySession, true)
  return { tracker, session }
}

const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0)
}

async function finishTurn(session: FakeSession, screen: string): Promise<void> {
  session.full = screen
  session.idle = 99_999
  await vi.advanceTimersByTimeAsync(3000)
}

describe('a turn\'s start line asked beside the main thread', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records the exact line that was asked for, and waits for no child process', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'first ask\r')
    expect(session.asks).toHaveLength(1)
    session.asks[0](120)
    await finishTurn(session, '⏺ done')

    session.idle = 0
    session.emit('input', 'second ask\r')
    session.asks[1](155)
    await finishTurn(session, '⏺ done more')

    const records = tracker.history('term-1')
    expect(records[0].scrollLine).toBe(120)
    expect(records[1].scrollLine).toBe(155)
    expect(session.waited).toBe(0)
    tracker.disposeAll()
  })

  it('stamps nothing while the line is unknown, and the exact line once it is', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'fix it\r')
    session.asks[0](0)
    await finishTurn(session, '⏺ done, all tests pass')

    session.idle = 0
    session.emit('input', 'second ask\r')
    const live = (reply: string): void =>
      tracker.replaceHistory('term-1', [
        { index: 1, prompt: 'fix it', reply: 'done, all tests pass', uuid: 'u1', startedAt: 1, endedAt: 2 },
        { index: 2, prompt: 'second ask', reply, uuid: 'u2', startedAt: Date.now(), endedAt: Date.now() }
      ])
    // The reconcile beats the answer: no line is known, so none is stamped (a guess would stay for good).
    live('')
    expect(tracker.history('term-1')[1].scrollLine).toBeUndefined()

    session.asks[1](48)
    await settle()
    live('so far')
    expect(tracker.history('term-1')[1].scrollLine).toBe(48)
    tracker.disposeAll()
  })

  it('drops an answer the next turn\'s ask overtook', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.emit('input', 'first ask\r')
    // The first turn ends before herdr answered, and the second begins.
    await finishTurn(session, '⏺ done')
    session.idle = 0
    session.emit('input', 'second ask\r')
    expect(session.asks).toHaveLength(2)
    session.asks[1](300)
    await settle()
    // The first ask answers late: it is not this turn's line.
    session.asks[0](100)
    await settle()
    await finishTurn(session, '⏺ done more')
    expect(tracker.history('term-1').at(-1)?.scrollLine).toBe(300)
    tracker.disposeAll()
  })

  it('falls back to the snapshot taken at the turn\'s start when herdr has no answer', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.full = 'one\ntwo\nthree'
    session.emit('input', 'first ask\r')
    // Words arrive before the answer: the fallback counts the snapshot of the start, not the screen now.
    session.full = 'one\ntwo\nthree\nfour\nfive\nsix'
    session.asks[0](null)
    await finishTurn(session, 'one\ntwo\nthree\nfour\n⏺ done')

    session.idle = 0
    session.emit('input', 'second ask\r')
    session.fails[1](new Error('herdr went away'))
    await finishTurn(session, 'one\ntwo\nthree\nfour\n⏺ done\n⏺ again')

    const records = tracker.history('term-1')
    expect(records[0].scrollLine).toBe(3)
    expect(records[1].scrollLine).toBe(5)
    tracker.disposeAll()
  })

  it('reads the anchor at once on a backend with nothing to ask beside', async () => {
    vi.useFakeTimers()
    const { tracker, session } = makeTracker()
    session.scrollAnchorSoon = () => null
    session.emit('input', 'first ask\r')
    await finishTurn(session, '⏺ done')
    expect(tracker.history('term-1')[0].scrollLine).toBe(7)
    expect(session.waited).toBe(1)
    tracker.disposeAll()
  })
})
