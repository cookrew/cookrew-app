// THE CLAUDE PARSER, WRITTEN DOWN AND MADE AGAIN (shared/claude-trace-state.ts).
//
// main/kept-documents.ts keeps what the parser made of a transcript, and the
// next daemon goes on from there instead of reading the file from its first
// line. That is right only if an accumulator made from a written state does,
// from then on, exactly what the one that gave it would have done. So the
// state is written as JSON and read back at EVERY line of a session that has
// something of everything the fold remembers between two lines, at every line
// in a row, and at a few hundred places drawn at random: each time the blocks,
// the compactions, the block lines and the state itself must be the same text
// as the one fold's.

import { describe, expect, it } from 'vitest'
import { claudeTraceStateOf, type ClaudeTraceState } from '../src/shared/claude-trace-state'
import { createClaudeTraceAccumulator, type ClaudeTraceAccumulator } from '../src/shared/trace-blocks'

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
let clock = 0
const at = (): string => new Date(T0 + (clock += 1_000)).toISOString()
const line = (record: Record<string, unknown>): string => JSON.stringify({ timestamp: at(), ...record })

let ids = 0
const prompt = (text: string, parentUuid?: string | null): string =>
  line({ type: 'user', uuid: `u${(ids += 1)}`, ...(parentUuid !== undefined ? { parentUuid } : {}), message: { role: 'user', content: text } })
/** A submission in a record that has no uuid of its own. */
const nameless = (text: string, parentUuid: string): string => line({ type: 'user', parentUuid, message: { role: 'user', content: text } })
const imagePrompt = (text: string, parentUuid?: string): string =>
  line({
    type: 'user',
    uuid: `u${(ids += 1)}`,
    ...(parentUuid !== undefined ? { parentUuid } : {}),
    imagePasteIds: [1],
    message: { role: 'user', content: [{ type: 'text', text }, { type: 'image', source: {} }] }
  })
const said = (text: string, stop: string | null): string =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop } })
const thought = (text: string): string =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: text }, { type: 'text', text: 'after thinking' }], stop_reason: null } })
const tool = (...toolIds: string[]): string =>
  line({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: toolIds.map((id) => ({ type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } })),
      stop_reason: 'tool_use'
    }
  })
const result = (id: string, content = 'ok'): string =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
const command = (name: string, args = ''): string =>
  line({ type: 'user', message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>` } })
const printed = (text: string): string =>
  line({ type: 'user', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } })
const systemCommand = (name: string): string =>
  line({ type: 'system', subtype: 'local_command', content: `<command-name>/${name}</command-name>\n<command-args></command-args>` })
const queued = (operation: string, content?: string): string =>
  line({ type: 'queue-operation', operation, ...(content !== undefined ? { content } : {}) })
const delivered = (words: string): string =>
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: words, commandMode: 'prompt', origin: { kind: 'human' } } })
const compacted = (): string =>
  line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 9, postTokens: 3 } })
const failed = (): string =>
  line({ type: 'assistant', isApiErrorMessage: true, error: 'overloaded', message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 529' }], stop_reason: 'stop_sequence' } })
const atRest = (): string => line({ type: 'system', subtype: 'turn_duration', durationMs: 61_234 })

/** Something of everything the fold remembers between two lines. */
function session(): string[] {
  return [
    // Commands before the first prompt, one with what it printed.
    systemCommand('model'),
    printed('Set model to opus'),
    command('rename', 'a name'),
    prompt('first ask', null),
    thought('how to begin'),
    // Three calls in one message: one answered, one answered with nothing, one never.
    tool('toolu_1', 'toolu_2', 'toolu_3'),
    queued('enqueue', 'while you work'),
    result('toolu_1', 'a long listing'),
    result('toolu_2', ''),
    queued('enqueue', 'and this too'),
    queued('remove', 'while you work'),
    delivered('while you work'),
    said('one', null),
    // A command inside the turn, and what it printed.
    command('model', 'opus'),
    printed('Set model to opus'),
    said('done with one', 'end_turn'),
    atRest(),
    failed(),
    // An edit: two submissions under one parent are one checkpoint.
    prompt('second ask', 'p-edit'),
    imagePrompt('second ask, with a picture', 'p-edit'),
    tool('toolu_4'),
    compacted(),
    result('toolu_4'),
    said('two', 'end_turn'),
    // A goal as typed, and the record that says it was set.
    command('goal', 'ship it'),
    printed('Goal set: ship it'),
    said('on it', null),
    queued('enqueue', 'left waiting'),
    failed(),
    command('goal', 'never set'),
    atRest(),
    '{"type":"user","message":{"role":"user","content":"cut sh',
    prompt('last ask'),
    tool('toolu_5'),
    said('still at it', null)
  ]
}

/** Everything an accumulator answers with, and what it would be written down as. */
const sayOf = (accumulator: ClaudeTraceAccumulator): string =>
  JSON.stringify({
    blocks: accumulator.blocks(),
    markers: accumulator.markers(),
    blockLines: accumulator.blockLines(),
    state: accumulator.state()
  })

/** The state as a file holds it: written as JSON, read back, and found fit to go on from. */
function writtenAndRead(accumulator: ClaudeTraceAccumulator): ClaudeTraceState {
  const state = claudeTraceStateOf(JSON.parse(JSON.stringify(accumulator.state())))
  if (state === null) throw new Error('a state the parser gave was refused')
  return state
}

function foldOf(lines: readonly string[]): ClaudeTraceAccumulator {
  const accumulator = createClaudeTraceAccumulator()
  accumulator.feed([...lines])
  return accumulator
}

/** The fold cut at one line: written down there, and gone on with by another accumulator. */
function resumedAt(lines: readonly string[], cut: number): ClaudeTraceAccumulator {
  const second = createClaudeTraceAccumulator(writtenAndRead(foldOf(lines.slice(0, cut))))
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

describe('the Claude parser, made again from its state', () => {
  it('goes on from every line of a session as the one fold does', () => {
    const lines = session()
    const whole = sayOf(foldOf(lines))
    for (let cut = 0; cut <= lines.length; cut += 1) {
      expect(sayOf(resumedAt(lines, cut)), `cut before line ${cut}`).toBe(whole)
    }
    // The session does hold what it is meant to: a failed turn, a collapsed edit, a goal that opened a turn.
    const blocks = foldOf(lines).blocks()
    expect(blocks.map((block) => block.prompt)).toEqual(['first ask', 'second ask, with a picture', '/goal ship it', 'last ask'])
    expect(blocks[0].outcome).toBeUndefined()
    expect(blocks[2].outcome).toBe('failed')
  })

  it('is the same when it is written down and made again at every line in a row', () => {
    const lines = session()
    let accumulator = createClaudeTraceAccumulator()
    for (const one of lines) {
      accumulator.feed([one])
      accumulator = createClaudeTraceAccumulator(writtenAndRead(accumulator))
    }
    expect(sayOf(accumulator)).toBe(sayOf(foldOf(lines)))
  })

  it('gives its state without changing anything it goes on with', () => {
    const lines = session()
    for (let cut = 0; cut <= lines.length; cut += 1) {
      const accumulator = foldOf(lines.slice(0, cut))
      JSON.stringify(accumulator.state())
      accumulator.feed(lines.slice(cut))
      expect(sayOf(accumulator), `state taken before line ${cut}`).toBe(sayOf(foldOf(lines)))
    }
  })

  it('fills a result into the call the block holds, not into a copy of it', () => {
    const lines = [prompt('ask'), tool('toolu_a', 'toolu_b'), result('toolu_a', 'first')]
    const second = createClaudeTraceAccumulator(writtenAndRead(foldOf(lines)))
    second.feed([result('toolu_b', 'second'), result('toolu_a', 'never twice')])
    expect(second.blocks()[0].activity.map((call) => call.result)).toEqual(['first', 'second'])
  })

  it('writes down only the calls that still wait, each with its place', () => {
    const waiting = foldOf([prompt('ask'), tool('toolu_a', 'toolu_b', 'toolu_c'), result('toolu_a', 'first'), result('toolu_b', '')])
    // An empty result is no result: that call still waits, as it does in the fold.
    expect(waiting.state().pending).toEqual([['toolu_b', 1], ['toolu_c', 2]])
    // A new turn waits for none of the old one's.
    waiting.feed([prompt('next')])
    expect(waiting.state().pending).toEqual([])
  })

  it('puts what a command printed under the command, in the turn and before the first one', () => {
    const inside = createClaudeTraceAccumulator(writtenAndRead(foldOf([prompt('ask'), said('one', null), command('model', 'opus')])))
    expect(inside.state().lastCommand).toEqual({ in: 'added', at: 0 })
    inside.feed([printed('Set model to opus')])
    expect(inside.blocks()[0].added).toEqual([{ at: 3, calls: 0, thoughts: 0, text: '/model opus', command: true, output: 'Set model to opus' }])

    const before = createClaudeTraceAccumulator(writtenAndRead(foldOf([systemCommand('rename'), systemCommand('model')])))
    expect(before.state().lastCommand).toEqual({ in: 'lead', at: 1 })
    before.feed([printed('Set model to opus'), prompt('ask')])
    expect(before.blocks()[0].lead?.map((ran) => ran.output)).toEqual([undefined, 'Set model to opus'])
  })

  it('opens the turn of a goal typed before it was written down', () => {
    const second = createClaudeTraceAccumulator(writtenAndRead(foldOf([prompt('ask'), said('one', 'end_turn'), command('goal', 'ship it')])))
    expect(second.state().assigner.goal).toBe('/goal ship it')
    second.feed([printed('Goal set: ship it'), said('on it', null)])
    expect(second.blocks().map((block) => [block.index, block.prompt, block.reply])).toEqual([
      [1, 'ask', 'one'],
      [2, '/goal ship it', 'on it']
    ])
  })

  it('collapses a second submission under the parent it was written down with', () => {
    const second = createClaudeTraceAccumulator(writtenAndRead(foldOf([prompt('ask', 'p-1'), prompt('other', 'p-2')])))
    second.feed([prompt('other, again', 'p-2'), prompt('a third', 'p-3')])
    expect(second.blocks().map((block) => [block.index, block.prompt])).toEqual([
      [1, 'ask'],
      [2, 'other, again'],
      [3, 'a third']
    ])
  })

  it('keeps a checkpoint bound to its record when the next submission names none', () => {
    const lines = [prompt('ask', 'p-1')]
    const bound = foldOf(lines).blocks()[0].id
    const second = createClaudeTraceAccumulator(writtenAndRead(foldOf(lines)))
    // The same submission again, in a record without a uuid of its own.
    second.feed([nameless('ask, said better', 'p-1')])
    expect(second.blocks().map((block) => [block.id, block.prompt])).toEqual([[bound, 'ask, said better']])
  })

  it('keeps a turn answered: an error after its end takes nothing back', () => {
    const second = createClaudeTraceAccumulator(writtenAndRead(foldOf([prompt('ask'), said('done', 'end_turn')])))
    expect(second.state().answered).toBe(true)
    second.feed([failed()])
    expect(second.blocks()[0].outcome).toBeUndefined()
  })

  it('goes on the same from places drawn at random in sessions drawn at random', () => {
    const next = seeded(20261225)
    const pool = [...session(), queued('dequeue'), queued('popAll', 'left waiting'), result('toolu_5'), printed('late words'), nameless('said again', 'p-edit'), '', '   ']
    for (let round = 0; round < 300; round += 1) {
      const lines = Array.from({ length: 4 + Math.floor(next() * 40) }, () => pool[Math.floor(next() * pool.length)])
      const cut = Math.floor(next() * (lines.length + 1))
      expect(sayOf(resumedAt(lines, cut)), `round ${round}, cut before line ${cut}`).toBe(sayOf(foldOf(lines)))
    }
  })
})

describe('a state read from a file', () => {
  const good = (): Record<string, unknown> =>
    JSON.parse(JSON.stringify(foldOf([systemCommand('model'), prompt('ask'), tool('toolu_a'), command('model', 'opus')]).state())) as Record<string, unknown>

  it('is taken as the parser gave it', () => {
    const state = good()
    expect(claudeTraceStateOf(state)).toBe(state)
    expect(claudeTraceStateOf(JSON.parse(JSON.stringify(createClaudeTraceAccumulator().state())))).not.toBeNull()
  })

  it('is refused when the parser could not go on from it', () => {
    const block = (state: Record<string, unknown>): Record<string, unknown> => (state.blocks as Record<string, unknown>[])[0]
    const broken: [string, (state: Record<string, unknown>) => void][] = [
      ['blocks that are not a list', (state) => { state.blocks = {} }],
      ['a block without its reply', (state) => { delete block(state).reply }],
      ['a block whose activity is not a list', (state) => { block(state).activity = 'none' }],
      ['a call that is not an object', (state) => { block(state).activity = ['Bash'] }],
      ['a block numbered from nothing', (state) => { block(state).index = 0 }],
      ['added words that are not a list', (state) => { block(state).added = 'words' }],
      ['one block line too few', (state) => { state.blockLines = [] }],
      ['a block line that is not a count', (state) => { state.blockLines = [1.5] }],
      ['markers that are not a list', (state) => { state.markers = null }],
      ['a count that is not the number of blocks', (state) => { (state.assigner as Record<string, unknown>).count = 2 }],
      ['a goal that is not words', (state) => { (state.assigner as Record<string, unknown>).goal = 7 }],
      ['a parent that is not a name', (state) => { (state.assigner as Record<string, unknown>).currentParent = 7 }],
      ['a waiting call outside the activity', (state) => { state.pending = [['toolu_a', 1]] }],
      ['a waiting call at no place', (state) => { state.pending = [['toolu_a', -1]] }],
      ['a waiting call without its id', (state) => { state.pending = [[0, 0]] }],
      ['a queue of other things than words', (state) => { state.queue = [1] }],
      ['commands before the first prompt that are not a list', (state) => { state.lead = 'none' }],
      ['a command outside the added words', (state) => { state.lastCommand = { in: 'added', at: 1 } }],
      ['a command outside the ones before the first prompt', (state) => { state.lastCommand = { in: 'lead', at: 0 } }],
      ['a command in no list', (state) => { state.lastCommand = { in: 'nowhere', at: 0 } }],
      ['an answer that is not yes or no', (state) => { state.answered = 'yes' }],
      ['a line before the one before the first', (state) => { state.at = -2 }]
    ]
    for (const [what, breakIt] of broken) {
      const state = good()
      breakIt(state)
      expect(claudeTraceStateOf(state), what).toBeNull()
    }
    for (const other of [null, 7, 'state', []]) expect(claudeTraceStateOf(other)).toBeNull()
  })
})
