// Perf 2026-12-25: in the first minute of every run the daemon stood still for 1.3 s. The app asks
// for the history of every card of the open workspace as it connects; the asks arrive together and
// each answer was a first read of that card's ledger, made back to back in one task.
import { describe, expect, it } from 'vitest'
import type { TurnRecord } from '../src/shared/turn'
import { historyAsks, type HistorySource } from '../src/main/turn-history-asks'

const record = (index: number, prompt: string): TurnRecord => ({ index, prompt, reply: `re: ${prompt}`, startedAt: index, endedAt: index + 1 })

/** A tracker whose first read of a card costs `coldMs` of the thread and is in memory afterwards. */
function tracker(coldMs: number): HistorySource & { reads: string[] } {
  const held = new Map<string, TurnRecord[]>()
  const reads: string[] = []
  return {
    reads,
    historyHeld: (id) => held.has(id),
    history: (id) => {
      const known = held.get(id)
      if (known) return known
      reads.push(id)
      const until = performance.now() + coldMs
      while (performance.now() < until) {
        // The whole ledger, parsed on this thread.
      }
      const loaded = [record(0, `first words of ${id}`)]
      held.set(id, loaded)
      return loaded
    }
  }
}

describe('histories asked for together', () => {
  it('each caller gets its own card, read once', async () => {
    const source = tracker(0)
    const ask = historyAsks(source)
    const ids = ['a', 'b', 'c', 'a']
    const answers = await Promise.all(ids.map((id) => ask(id)))
    expect(answers.map((list) => list[0].prompt)).toEqual(ids.map((id) => `first words of ${id}`))
    expect(source.reads).toEqual(['a', 'b', 'c'])
  })

  it('the daemon does its other work between the first reads, not after the last', async () => {
    const source = tracker(3)
    const ask = historyAsks(source, { holdMs: 2 })
    const order: string[] = []
    setImmediate(() => order.push('other work'))
    await Promise.all(
      Array.from({ length: 6 }, (_, index) => ask(`card-${index}`).then(() => order.push(`card-${index}`)))
    )
    expect(order).toEqual(['card-0', 'other work', 'card-1', 'card-2', 'card-3', 'card-4', 'card-5'])
  })

  it('a history in memory is answered past the line of first reads', async () => {
    const source = tracker(0)
    let release: () => void = () => undefined
    const stopped = new Promise<void>((resolve) => (release = resolve))
    let clock = 0
    // The line lets go after its first read and stays there until released.
    const ask = historyAsks(source, { holdMs: 1, now: () => (clock += 1), pause: () => stopped })
    await ask('warm')
    const cold = [ask('cold-1'), ask('cold-2')]
    await new Promise((resolve) => setImmediate(resolve))
    expect(source.reads).toEqual(['warm', 'cold-1'])
    expect((await ask('warm'))[0].prompt).toBe('first words of warm')
    expect(source.reads).toEqual(['warm', 'cold-1'])
    release()
    await Promise.all(cold)
    expect(source.reads).toEqual(['warm', 'cold-1', 'cold-2'])
  })
})
