// CLAUDE'S TURN ACCUMULATOR, WRITTEN DOWN AND MADE AGAIN (shared/session-turns.ts).
//
// main/kept-sync.ts keeps what the accumulator made of a transcript, and the
// next daemon goes on from there instead of parsing the file from its first
// line. That is right only if an accumulator made from a written state does,
// from then on, exactly what the one that gave it would have done. So the
// state is written as JSON and read back at EVERY line of a session that has
// something of everything the accumulator remembers between two lines, at
// every line in a row, and at a few hundred places drawn at random: each time
// the records and the state must be the same text as one accumulator's.

import { describe, expect, it } from 'vitest'
import {
  createSessionTurnAccumulator,
  parseSessionTurns,
  sessionTurnAccumulatorStateOf,
  type SessionTurnAccumulator
} from '../src/shared/session-turns'

const T0 = Date.parse('2026-12-26T07:00:00.000Z')
let clock = 0
const at = (): string => new Date(T0 + (clock += 1_000)).toISOString()
const line = (record: Record<string, unknown>): string => JSON.stringify({ timestamp: at(), ...record })

/** The uuid the last record was written with: the next one hangs off it, as Claude chains a session. */
let last: string | null = null
let ids = 0
/** A record chained to the one before it. `parent` names another one to hang off. */
const chained = (record: Record<string, unknown>, parent?: string | null): string => {
  const uuid = `u${(ids += 1)}`
  const parentUuid = parent === undefined ? last : parent
  last = uuid
  return line({ uuid, parentUuid, ...record })
}

const prompt = (text: string, parent?: string | null): string => chained({ type: 'user', message: { role: 'user', content: text } }, parent)
const said = (text: string, stop: string | null): string =>
  chained({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop } })
const tool = (id: string): string =>
  chained({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }], stop_reason: 'tool_use' } })
const result = (id: string): string => chained({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
const hooks = (): string => chained({ type: 'system', subtype: 'stop_hook_summary' })
const atRest = (): string => chained({ type: 'system', subtype: 'turn_duration', durationMs: 1_234 })
const failed = (): string =>
  chained({ type: 'assistant', isApiErrorMessage: true, error: 'overloaded', message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 529' }], stop_reason: 'stop_sequence' } })
const command = (name: string, args = ''): string =>
  line({ type: 'user', message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>` } })
const printed = (text: string): string => line({ type: 'user', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } })
const queued = (operation: string, content: string): string => line({ type: 'queue-operation', operation, content })
const delivered = (words: string): string =>
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: words, commandMode: 'prompt', origin: { kind: 'human' } } })
const title = (): string => line({ type: 'ai-title', aiTitle: 'a name' })

/** Something of everything the accumulator remembers between two lines. */
function session(): string[] {
  last = null
  const lines: string[] = []
  const say = (...next: string[]): void => {
    lines.push(...next)
  }
  // A session record before the first prompt, then one prompt's own exchange, closed by Claude: proved single.
  say(title(), prompt('first ask', null), tool('t1'), result('t1'), said('one', 'end_turn'), hooks(), atRest())
  // Hangs off the finished turn: anchored. Words taken in while it ran, and a line nobody can read.
  say(prompt('second ask'), tool('t2'), queued('enqueue', 'while you work'), delivered('while you work'), result('t2'))
  say('{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"cut sh', '', said('two', 'end_turn'), atRest())
  // An edit: two submissions under one parent are one turn, and the second gives it its words.
  const editedUnder = last
  say(prompt('third ask', editedUnder), prompt('third ask, said better', editedUnder), said('three', null), tool('t3'))
  // The owner stops it; the next one is opened by a goal as typed and the record that says it was set.
  say(line({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }))
  say(command('goal', 'ship it'), printed('Goal set: ship it'), said('on it', null), failed())
  // A goal that was never set opens nothing; then a turn still open at the end of the file.
  say(command('goal', 'never set'), atRest(), prompt('last ask'), tool('t4'), result('t4'), said('still at it', null))
  return lines
}

/** Everything an accumulator answers with, and what it would be written down as. */
const sayOf = (accumulator: SessionTurnAccumulator): string =>
  JSON.stringify({ records: accumulator.records(), state: accumulator.state?.() })

function foldOf(lines: readonly string[]): SessionTurnAccumulator {
  const accumulator = createSessionTurnAccumulator()
  accumulator.feed([...lines])
  return accumulator
}

/** The state as a file holds it: written as JSON, read back, and gone on from by the parser's own resume. */
function writtenAndRead(accumulator: SessionTurnAccumulator): SessionTurnAccumulator {
  const resumed = parseSessionTurns.resumeAccumulator?.(JSON.parse(JSON.stringify(accumulator.state?.())))
  if (resumed === null || resumed === undefined) throw new Error('a state the accumulator gave was refused')
  return resumed
}

/** The fold cut at one line: written down there, and gone on with by another accumulator. */
function resumedAt(lines: readonly string[], cut: number): SessionTurnAccumulator {
  const second = writtenAndRead(foldOf(lines.slice(0, cut)))
  second.feed(lines.slice(cut))
  return second
}

/** A generator that gives the same numbers every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

describe("Claude's turn accumulator, made again from its state", () => {
  it('has, in its session, every shape the state remembers', () => {
    const turns = parseSessionTurns(session())
    expect(turns.map((turn) => [turn.index, turn.prompt, turn.reply])).toEqual([
      [1, 'first ask', 'one'],
      [2, 'second ask', 'two'],
      [3, 'third ask, said better', 'three'],
      // The model service's failure is what the turn ends on: its words are the reply.
      [4, '/goal ship it', 'API Error: 529'],
      [5, 'last ask', 'still at it']
    ])
    expect(turns.map((turn) => turn.inputs)).toEqual(['single', 'mixed', 'mixed', 'mixed', undefined])
    expect(turns.map((turn) => turn.outcome)).toEqual([undefined, undefined, 'interrupted', 'failed', undefined])
    expect(turns[1].absorbed?.map((taken) => taken.words)).toEqual(['while you work'])
    expect(turns.map((turn) => turn.final === true)).toEqual([true, true, true, true, false])
  })

  it('says the same as one accumulator, cut at every line', () => {
    const lines = session()
    const whole = sayOf(foldOf(lines))
    for (let cut = 0; cut <= lines.length; cut += 1) expect(sayOf(resumedAt(lines, cut)), `cut at ${cut}`).toBe(whole)
  })

  it('says the same when it is written down and read back at every line in a row', () => {
    const lines = session()
    let accumulator = createSessionTurnAccumulator()
    for (const [index, next] of lines.entries()) {
      accumulator = writtenAndRead(accumulator)
      accumulator.feed([next])
      expect(sayOf(accumulator), `after line ${index}`).toBe(sayOf(foldOf(lines.slice(0, index + 1))))
    }
  })

  it('says the same at places drawn at random, several in one run', () => {
    const lines = session()
    const whole = sayOf(foldOf(lines))
    const random = seeded(20261226)
    for (let trial = 0; trial < 300; trial += 1) {
      const cuts = [...new Set(Array.from({ length: 1 + Math.floor(random() * 4) }, () => Math.floor(random() * (lines.length + 1))))].sort((a, b) => a - b)
      let accumulator = createSessionTurnAccumulator()
      let from = 0
      for (const cut of cuts) {
        accumulator.feed(lines.slice(from, cut))
        accumulator = writtenAndRead(accumulator)
        from = cut
      }
      accumulator.feed(lines.slice(from))
      expect(sayOf(accumulator), `cuts ${cuts.join(',')}`).toBe(whole)
    }
  })

  it('remembers what came before the first prompt', () => {
    last = null
    // Words waiting in the queue before anything was asked: the first turn is not provably its prompt's alone.
    const lines = [queued('enqueue', 'early words'), prompt('ask', null), said('answer', 'end_turn'), hooks(), atRest()]
    expect(parseSessionTurns(lines).map((turn) => turn.inputs)).toEqual([undefined])
    expect(parseSessionTurns(lines.slice(1)).map((turn) => turn.inputs)).toEqual(['single'])
    for (let cut = 0; cut <= lines.length; cut += 1) expect(sayOf(resumedAt(lines, cut)), `cut at ${cut}`).toBe(sayOf(foldOf(lines)))
  })

  it('hands the whole history out once after it was made again, and only what changed after that', () => {
    const lines = session()
    const cut = lines.length - 3
    const second = writtenAndRead(foldOf(lines.slice(0, cut)))
    // Nothing was handed out by this accumulator yet: its first take is everything it stands on.
    const first = second.takeDelta?.()
    expect(first).toEqual({ kind: 'append', records: foldOf(lines.slice(0, cut)).records() })
    second.feed(lines.slice(cut))
    const next = second.takeDelta?.()
    expect(next?.kind).toBe('tail')
    expect(second.records()).toEqual(parseSessionTurns(lines))
  })

  it('does not change the accumulator it was taken from, nor is changed by it', () => {
    const lines = session()
    const first = foldOf(lines.slice(0, 9))
    const state = first.state?.()
    const before = JSON.stringify(state)
    first.feed(lines.slice(9))
    expect(JSON.stringify(state)).toBe(before)
    const second = parseSessionTurns.resumeAccumulator?.(state)
    second?.feed(lines.slice(9))
    expect(JSON.stringify(state)).toBe(before)
    expect(second?.records()).toEqual(first.records())
  })

  it('refuses a state that is not one of its own', () => {
    const good = JSON.parse(JSON.stringify(foldOf(session()).state?.())) as Record<string, unknown>
    expect(sessionTurnAccumulatorStateOf(good)).not.toBeNull()
    const turns = good.turns as Array<Record<string, unknown>>
    const assigner = good.assigner as Record<string, unknown>
    const proof = good.proof as Record<string, unknown>
    const bad: unknown[] = [
      null,
      'a string',
      [],
      {},
      { ...good, turns: 'none' },
      // One record fewer than the assigner counted.
      { ...good, turns: turns.slice(1) },
      { ...good, turns: [...turns.slice(0, -1), { ...turns[turns.length - 1], index: 99 }] },
      { ...good, turns: [...turns.slice(0, -1), { ...turns[turns.length - 1], reply: 7 }] },
      { ...good, turns: [...turns.slice(0, -1), { ...turns[turns.length - 1], endedAt: null }] },
      { ...good, assigner: { ...assigner, count: 'five' } },
      { ...good, assigner: { ...assigner, goal: 3 } },
      { ...good, proof: { ...proof, preambleForeign: 'no' } },
      { ...good, proof: { ...proof, current: { ...(proof.current as object), chain: [1, 2] } } },
      { ...good, proof: { ...proof, current: { ...(proof.current as object), closed: 'yes' } } }
    ]
    for (const state of bad) {
      expect(sessionTurnAccumulatorStateOf(state), JSON.stringify(state)?.slice(0, 80)).toBeNull()
      expect(parseSessionTurns.resumeAccumulator?.(state)).toBeNull()
    }
  })
})
