// WHICH CARDS OF A SLEEP SWEEP CAN BE RESUMED (src/main/sleep-resumable.ts).
//
// The live claude records were read again for every stretch between two turns
// of the loop. What is pinned: they are read once for a sweep, however often
// the sweep lets go of the thread, every card is asked with that one reading,
// and a sweep of no cards reads nothing.

import { describe, expect, it } from 'vitest'
import { resumableCards } from '../src/main/sleep-resumable'

const cards = (count: number): Array<{ id: string }> => Array.from({ length: count }, (_, i) => ({ id: `card-${i}` }))

/** A sweep that lets go of the thread after every card. */
const lettingGoEachCard = (): { options: { holdMs: number; pause: () => Promise<void> }; pauses: () => number } => {
  let pauses = 0
  return {
    options: {
      holdMs: 0,
      pause: () => {
        pauses += 1
        return new Promise<void>((resolve) => setImmediate(resolve))
      }
    },
    pauses: () => pauses
  }
}

describe('the cards of a sleep sweep', () => {
  it('reads what the cards share once, however often the sweep lets go of the thread', async () => {
    const pace = lettingGoEachCard()
    let readings = 0
    const seen: unknown[] = []
    const out = await resumableCards(
      cards(6),
      () => {
        readings += 1
        return { reading: readings }
      },
      (card, shared) => {
        seen.push(shared)
        return card.id !== 'card-2'
      },
      pace.options
    )
    expect(pace.pauses()).toBe(5)
    expect(readings).toBe(1)
    expect(new Set(seen).size).toBe(1)
    expect(seen).toHaveLength(6)
    expect([...out.entries()]).toEqual([
      ['card-0', true],
      ['card-1', true],
      ['card-2', false],
      ['card-3', true],
      ['card-4', true],
      ['card-5', true]
    ])
  })

  it('reads it before the first card is asked', async () => {
    const order: string[] = []
    await resumableCards(
      cards(2),
      () => {
        order.push('read')
        return null
      },
      (card) => {
        order.push(card.id)
        return true
      }
    )
    expect(order).toEqual(['read', 'card-0', 'card-1'])
  })

  it('reads nothing for a sweep of no cards', async () => {
    let readings = 0
    const out = await resumableCards(
      [],
      () => {
        readings += 1
        return null
      },
      () => true
    )
    expect(readings).toBe(0)
    expect(out.size).toBe(0)
  })

  it('lets what a card throws end the sweep, as the sweep does with it', async () => {
    await expect(
      resumableCards(
        cards(3),
        () => null,
        (card) => {
          if (card.id === 'card-1') throw new Error('a session file could not be read')
          return true
        }
      )
    ).rejects.toThrow('a session file could not be read')
  })
})
