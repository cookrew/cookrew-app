// HISTORIES ASKED FOR TOGETHER ARE READ ONE AFTER ANOTHER.
//
// A card's history is in memory once it has been read. The first read is the
// whole ledger of that card, its notes and its marks, parsed on this thread:
// 2 ms for most cards, 80 ms for the largest (measured 2026-12-25 over 283
// ledgers of 24 MB). One read is nothing. The app asks for every card of the
// open workspace when it connects, the asks arrive in one piece, and their
// answers were made back to back with no turn of the loop between them: 1.3 s
// in which the daemon did nothing else, in the first minute of every run.
//
// So a first read waits its turn in a line (paced.ts), and a history already
// in memory is answered at once, past the line.

import type { TurnRecord } from '../shared/turn'
import { pacedLine, type PaceOptions } from './paced'

/** What holds the histories: the turn tracker. */
export interface HistorySource {
  /** Whether history() answers from memory, with no read of the ledger. */
  historyHeld(terminalId: string): boolean
  history(terminalId: string): TurnRecord[]
}

/** `source.history` for callers that ask for many cards at once. */
export function historyAsks(
  source: HistorySource,
  options: PaceOptions = {}
): (terminalId: string) => Promise<TurnRecord[]> {
  const firstRead = pacedLine(options)
  return async (terminalId) =>
    source.historyHeld(terminalId) ? source.history(terminalId) : firstRead(() => source.history(terminalId))
}
