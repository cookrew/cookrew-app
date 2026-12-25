// WHICH CARDS OF A SLEEP SWEEP CAN BE RESUMED (index.ts · sleepSweep).
//
// The sweep asks every running card whether its own conversation can be
// resumed. A whole session file may be read for one card, so the cards are
// asked between turns of the loop (paced.ts). What every card's answer leans
// on, and what is the same for all of them — the live claude records — was
// read inside the question: once for each stretch between two turns of the
// loop, so the more often the sweep let go of the thread, the more often it
// read them all again (281 ms of a sweep of 375 ms on the live daemon,
// 2026-12-25). It is read once here, before the first card, and handed to
// each question.

import { pacedMap, type PaceOptions } from './paced'

/**
 * Every card's answer by its id, in the order given. `shared` is read once,
 * before the first card is asked; a sweep of no cards reads nothing.
 */
export async function resumableCards<N extends { id: string }, S>(
  cards: readonly N[],
  shared: () => S,
  resumable: (card: N, shared: S) => boolean,
  options: PaceOptions = {}
): Promise<Map<string, boolean>> {
  if (cards.length === 0) return new Map()
  const once = shared()
  return new Map(await pacedMap(cards, (card) => [card.id, resumable(card, once)] as const, options))
}
