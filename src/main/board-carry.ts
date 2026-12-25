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
import { writeFileAtomic } from './atomic-file'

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
