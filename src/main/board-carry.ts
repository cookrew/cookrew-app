// THE TURNS OPEN WHEN THE APP GOES DOWN, KEPT FOR THE NEXT START (board-turns.ts).
//
// A line goes for review when its agent's turn ends, and only a daemon that saw
// the turn begin saw it end. The app updates itself several times a day while
// the agents work on in herdr: measured 12-21 to 12-25, four turns of 51 s to
// 5.5 min ended while one of 47 updates was replacing it, or in the seconds a
// detected end settles (SETTLE_MS) just before. Nobody closed what they held,
// and it stayed "in progress" until the agent was next spoken to. So each turn
// in flight is written down, by its card's id alone, until its lines are closed.

import { readFileSync } from 'node:fs'
import type { TurnPhase, TurnRecord } from '../shared/turn'
import { writeFileAtomic } from './atomic-file'
import type { HerdrStatus } from './herdr-agent-status'

export interface CarriedTurn {
  /** The card's id. */
  readonly id: string
  /** When this daemon saw it begin (ms). */
  readonly since: number
  /** The cards wired to the agent then: the others are what it made. */
  readonly had: readonly string[]
}

export interface TurnCarry {
  load(): readonly CarriedTurn[]
  save(turns: readonly CarriedTurn[]): void
}

const isCarried = (row: unknown): row is CarriedTurn => {
  const r = row as Partial<CarriedTurn> | null
  return typeof r?.id === 'string' && typeof r.since === 'number' && Array.isArray(r.had) && r.had.every((id) => typeof id === 'string')
}

export function carryFile(file: string): TurnCarry {
  return {
    load: () => {
      try {
        const rows: unknown = JSON.parse(readFileSync(file, 'utf8'))
        return Array.isArray(rows) ? rows.filter(isCarried) : []
      } catch {
        return [] // the first start, or a file that cannot be read: nothing is carried
      }
    },
    save: (turns) => {
      try {
        writeFileAtomic(file, JSON.stringify(turns))
      } catch (error) {
        console.error('[cookrew] todo board: the open turns could not be written down:', error)
      }
    }
  }
}

/** How long the last line of an open turn must have stood before herdr's word that its agent rests is believed: as long as an ask waits (turn-tracker.ts). */
export const OPEN_TURN_QUIET_MS = 15 * 60_000

export interface AwayFacts {
  readonly phase: TurnPhase | undefined
  readonly status: HerdrStatus | null
  readonly paneAlive: boolean
  /** Its harness keeps a file that says when a turn is over. */
  readonly keepsFile: boolean
  /** The newest turn read in that file. */
  readonly last: Pick<TurnRecord, 'final' | 'endedAt' | 'reply'> | undefined
}

/**
 * Has a turn the last run left open at `since` ended? Its reply when it has, null while that is not certain.
 * The agent's own file comes first: herdr can say "idle" of an agent at work, so its word closes a turn only
 * where no file tells, or over an open one whose last line is old (Claude writes no end for some it was cut off in).
 */
export function endedAway(facts: AwayFacts, since: number, now: number): { reply: string | null } | null {
  const { phase, status, last } = facts
  if (phase === 'thinking' || phase === 'waiting' || status === 'working' || status === 'blocked') return null
  if (last?.final === true && last.endedAt >= since) return { reply: last.reply || null }
  if (!facts.paneAlive) return { reply: null }
  if (status === null) return null
  if (!facts.keepsFile) return { reply: null }
  // Not read as far as that turn yet, or open and moving a moment ago.
  if (last === undefined || last.final === true || now - last.endedAt < OPEN_TURN_QUIET_MS) return null
  return { reply: null }
}
