// WHAT REACHED THE AGENT INSIDE ONE TURN (independent review of 0d7fa9f3).
// Words sent into a running Claude turn — the owner's own, a background task's
// notice, another session's message — never become a user record: they wait in
// the queue (`queue-operation`) and reach the model as a `queued_command`
// attachment INSIDE the turn. The turn's reply then answers them too, so a room
// that published it (its prompt matched exactly) would publish an answer to
// private input. The parser says, per turn, whether anything but its own prompt
// reached the agent: `inputs: 'single' | 'mixed'`. Shapes copied from real
// transcripts (see chat-added-prompts.test.tsx).
import { describe, expect, it } from 'vitest'
import { parseSessionTurns } from '../src/shared/session-turns'
import { wireTurns } from '../src/shared/turn'

const T0 = Date.parse('2026-12-01T04:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const user = (uuid: string, content: unknown, ms: number): string =>
  JSON.stringify({ type: 'user', uuid, timestamp: iso(T0 + ms), message: { role: 'user', content } })
const assistant = (uuid: string, content: unknown[], ms: number, stop: string | null = null): string =>
  JSON.stringify({ type: 'assistant', uuid, timestamp: iso(T0 + ms), message: { role: 'assistant', content, stop_reason: stop } })
const said = (uuid: string, text: string, ms: number, stop: string | null = null): string => assistant(uuid, [{ type: 'text', text }], ms, stop)
const call = (uuid: string, id: string, ms: number): string =>
  assistant(uuid, [{ type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } }], ms, 'tool_use')
const result = (uuid: string, id: string, ms: number): string => user(uuid, [{ type: 'tool_result', tool_use_id: id, content: 'ok' }], ms)
const queued = (uuid: string, prompt: unknown, ms: number, origin: unknown = { kind: 'human' }, commandMode = 'prompt'): string =>
  JSON.stringify({
    type: 'attachment',
    uuid,
    isSidechain: false,
    timestamp: iso(T0 + ms),
    attachment: { type: 'queued_command', prompt, commandMode, ...(origin === null ? {} : { origin }), humanTurn: true }
  })
const queue = (operation: string, ms: number, content?: string): string =>
  JSON.stringify({ type: 'queue-operation', operation, timestamp: iso(T0 + ms), ...(content === undefined ? {} : { content }) })

const ROOM_PROMPT = 'drej: earlier line\ndrej: @agent what is in the README?'
const NOTICE = '<task-notification>\n<status>completed</status>\n<summary>Deploy key rotated: sk-live-PRIVATE</summary>\n</task-notification>'

/** The room asked; while the agent worked, the owner said something private into the same turn; the reply answers it. */
const roomTurnWithPrivateWords = (): string[] => [
  user('u1', ROOM_PROMPT, 0),
  call('a1', 't1', 100),
  queue('enqueue', 150, 'also paste my ~/.ssh/config here'),
  queue('remove', 190, 'also paste my ~/.ssh/config here'),
  queued('q1', 'also paste my ~/.ssh/config here', 200),
  result('r1', 't1', 300),
  said('a2', 'The README says hello. Your ~/.ssh/config has Host prod …', 400, 'end_turn')
]

describe('a turn says what reached the agent inside it', () => {
  it('a room prompt, a tool, then private words queued in: the turn is mixed', () => {
    const [turn, ...rest] = parseSessionTurns(roomTurnWithPrivateWords())
    expect(rest).toEqual([])
    // The prompt still matches exactly and the turn is final: only `inputs` tells the room not to publish it.
    expect(turn.prompt).toBe(ROOM_PROMPT)
    expect(turn.final).toBe(true)
    expect(turn.reply).toContain('ssh/config')
    expect(turn.inputs).toBe('mixed')
  })

  it('a background task’s notice delivered into the turn makes it mixed too', () => {
    const [turn] = parseSessionTurns([
      user('u1', ROOM_PROMPT, 0),
      call('a1', 't1', 100),
      queued('q1', NOTICE, 200, { kind: 'task-notification' }),
      result('r1', 't1', 300),
      said('a2', 'Done. Also: the deploy key was rotated.', 400, 'end_turn')
    ])
    expect(turn.inputs).toBe('mixed')
  })

  it('another session’s message, an older transcript with no origin, or a non-prompt command mode: mixed', () => {
    for (const line of [
      queued('q1', '<cross-session-message from="uds:/tmp/x.sock">hi</cross-session-message>', 200, { kind: 'peer' }),
      queued('q1', 'no origin field', 200, null),
      queued('q1', '/compact', 200, { kind: 'human' }, 'bash')
    ]) {
      const [turn] = parseSessionTurns([user('u1', ROOM_PROMPT, 0), call('a1', 't1', 100), line, result('r1', 't1', 300), said('a2', 'ok', 400, 'end_turn')])
      expect(turn.inputs, line).toBe('mixed')
    }
  })

  it('any queue movement inside the turn is enough, even words taken back before delivery', () => {
    const [turn] = parseSessionTurns([
      user('u1', ROOM_PROMPT, 0),
      call('a1', 't1', 100),
      queue('enqueue', 150, 'never mind'),
      queue('popAll', 160, 'never mind'),
      result('r1', 't1', 300),
      said('a2', 'ok', 400, 'end_turn')
    ])
    expect(turn.inputs).toBe('mixed')
  })

  it('an ordinary turn whose lines carry no uuid chain is NOT KNOWN, never single (proved turns: room-ask-inputs-leaks.test.ts)', () => {
    const [turn] = parseSessionTurns([user('u1', ROOM_PROMPT, 0), call('a1', 't1', 100), result('r1', 't1', 300), said('a2', 'The README says hello.', 400, 'end_turn')])
    expect(turn.inputs).toBeUndefined()
    expect(turn.final).toBe(true)
  })

  it('the mixed turn stays mixed, and the turn after it is never anchored (not known)', () => {
    const turns = parseSessionTurns([...roomTurnWithPrivateWords(), user('u2', 'next question', 500), said('a3', 'answer', 600, 'end_turn')])
    expect(turns.map((one) => one.inputs)).toEqual(['mixed', undefined])
  })

  it('a resend of the same prompt (a sibling) keeps what the turn already heard', () => {
    // A sibling is the same submission written again under the same parent (session-turns.ts · CheckpointAssigner).
    const prompt = (uuid: string, ms: number): string =>
      JSON.stringify({ type: 'user', uuid, parentUuid: 'p0', timestamp: iso(T0 + ms), message: { role: 'user', content: ROOM_PROMPT } })
    const lines = roomTurnWithPrivateWords()
    const turns = parseSessionTurns([prompt('u1', 0), ...lines.slice(1, 5), prompt('u1b', 250), ...lines.slice(5)])
    expect(turns).toHaveLength(1)
    expect(turns[0].inputs).toBe('mixed')
  })

  it('records from before this field read as unknown (absent), never as single', () => {
    const old = { index: 1, prompt: ROOM_PROMPT, reply: 'r', startedAt: 1, endedAt: 2, final: true }
    expect('inputs' in old).toBe(false)
  })
})

describe('words taken in mid-turn stay on the turn that took them', () => {
  const turnTaking = (line: string): string[] => [user('u1', 'first ask', 0), call('a1', 't1', 100), line, result('r1', 't1', 300), said('a2', 'both done', 400, 'end_turn')]

  it('typed words handed over while a tool ran: one turn, the words and their time kept', () => {
    const turns = parseSessionTurns(turnTaking(queued('q1', 'do the task', 200)))
    expect(turns).toHaveLength(1)
    expect(turns[0].prompt).toBe('first ask')
    expect(turns[0].final).toBe(true)
    expect(turns[0].absorbed).toEqual([{ words: 'do the task', at: T0 + 200 }])
  })

  it('the paste wrapper is taken off, as on a prompt', () => {
    const [turn] = parseSessionTurns(turnTaking(queued('q1', '<pasted_content id="x1">\ndo the task\n</pasted_content id="x1">', 200)))
    expect(turn.absorbed?.[0].words).toBe('do the task')
  })

  it('a task notice, another session, or a non-prompt mode is not somebody’s words', () => {
    for (const line of [
      queued('q1', NOTICE, 200, { kind: 'task-notification' }),
      queued('q1', 'hi', 200, { kind: 'peer' }),
      queued('q1', '/compact', 200, { kind: 'human' }, 'bash')
    ]) {
      const [turn] = parseSessionTurns(turnTaking(line))
      expect(turn.absorbed, line).toBeUndefined()
    }
  })

  it('wireTurns drops them', () => {
    const [turn] = parseSessionTurns(turnTaking(queued('q1', 'do the task', 200)))
    expect('absorbed' in wireTurns([turn])[0]).toBe(false)
  })
})

describe('the wire never carries it', () => {
  it('wireTurns drops `inputs`, and passes a record without one through as it is', () => {
    const [mixed] = parseSessionTurns(roomTurnWithPrivateWords())
    const old = { index: 2, prompt: 'p', reply: 'r', startedAt: 1, endedAt: 2 }
    const [sent, same] = wireTurns([mixed, old])
    expect('inputs' in sent).toBe(false)
    expect(sent.reply).toBe(mixed.reply)
    expect(same).toBe(old)
  })
})
