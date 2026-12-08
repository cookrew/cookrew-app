// Owner 2026-12-08 「监控一下sous用量，怎么感觉一直在调用呢」: Sous's local model
// answered ~2,100 title requests in 17 hours. Every live turn asks again every
// 15 s, and a turn that sits still (an agent waiting on a question, or quiet
// between tool calls) asked about the very same text each time.
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TurnTracker } from '../src/main/turn-tracker'
import type { PtySession } from '../src/main/pty'
import type { TitleInput } from '../src/shared/sous'

class FakeSession extends EventEmitter {
  terminalId = 'term-1'
  full = ''
  idle = 0
  fullText(): string {
    return this.full
  }
  viewportText(): string {
    return this.full
  }
  idleFor(): number {
    return this.idle
  }
}

describe('Sous titles a live turn only when there is something new to read', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks once for a turn that prints nothing new, and again once it does', async () => {
    vi.useFakeTimers()
    const asked: TitleInput[] = []
    const tracker = new TurnTracker(async (input) => {
      asked.push(input)
      return `title ${asked.length}`
    }, null)
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)

    session.emit('input', 'fix the login bug\r')
    session.full = '⏺ Reading src/login.ts'
    // The agent stays in its turn (never quiet long enough to end it) for a minute.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tracker.list()[0].phase).toBe('thinking')
    expect(asked.length).toBe(1)

    session.full += '\n⏺ Editing src/login.ts'
    await vi.advanceTimersByTimeAsync(16_000)
    expect(asked.length).toBe(2)
    expect(asked[1].lines.join('\n')).toMatch(/Editing src\/login\.ts/)

    // Still again: nothing more is asked.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked.length).toBe(2)
    tracker.disposeAll()
  })

  it('asks again for a new turn even when its first screen reads the same', async () => {
    vi.useFakeTimers()
    let asked = 0
    const tracker = new TurnTracker(async () => {
      asked += 1
      return 'a title'
    }, null)
    const session = new FakeSession()
    tracker.track(session as unknown as PtySession, true)
    session.emit('input', 'run the tests\r')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(asked).toBe(1)
    // The turn ends, and the same prompt starts the next one.
    session.idle = 99_999
    session.full = '⏺ done'
    await vi.advanceTimersByTimeAsync(3_000)
    session.idle = 0
    const before = asked
    session.emit('input', 'run the tests\r')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(asked).toBeGreaterThan(before)
    tracker.disposeAll()
  })
})
