// WHAT A LINE WRITTEN AFTER THE TURNS WERE READ MAY LEAVE ALONE
// (shared/trace-blocks.ts · claudeLineKeepsTurnRecords).
//
// main/kept-turns.ts answers a card's turns from what it kept while every
// line written since "keeps the turn records". That is a statement about two
// parsers, the block fold and parseSessionTurns (which settles a turn's end),
// and nothing but running them holds it true: so every line this file knows
// is appended to every prefix of a made-up session, and to a few hundred
// prefixes drawn at random, and wherever the statement says "keeps", the
// records of both parsers are compared before and after.

import { describe, expect, it } from 'vitest'
import { parseSessionTurns } from '../src/shared/session-turns'
import { claudeLineKeepsTurnRecords, parseClaudeTraceDocument } from '../src/shared/trace-blocks'

const T0 = Date.parse('2026-12-25T09:00:00.000Z')
let clock = 0
const at = (): string => new Date(T0 + (clock += 1_000)).toISOString()
const line = (record: Record<string, unknown>): string => JSON.stringify({ timestamp: at(), ...record })

let ids = 0
const prompt = (text: string, parentUuid?: string): string =>
  line({ type: 'user', uuid: `u${(ids += 1)}`, ...(parentUuid ? { parentUuid } : {}), message: { role: 'user', content: text } })
const imagePrompt = (text: string): string =>
  line({ type: 'user', uuid: `u${(ids += 1)}`, message: { role: 'user', content: [{ type: 'text', text }, { type: 'image', source: {} }] } })
const said = (text: string, stop: string | null): string =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop } })
const tool = (id: string): string =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }], stop_reason: 'tool_use' } })
const result = (id: string): string =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
const command = (name: string, args = ''): string =>
  line({ type: 'user', message: { role: 'user', content: `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>` } })
const printed = (text: string): string =>
  line({ type: 'user', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } })
const systemCommand = (name: string): string =>
  line({ type: 'system', subtype: 'local_command', content: `<command-name>/${name}</command-name>\n<command-args></command-args>` })

/**
 * What Claude Code writes when nothing is being said: every type met on real
 * sessions (2026-12-25: 49,428 such lines in 53 of them, none of which moved a
 * field compared below).
 */
const AT_REST: readonly string[] = [
  line({ type: 'system', subtype: 'stop_hook_summary', hookCount: 3, hookInfos: [], preventedContinuation: false }),
  line({ type: 'system', subtype: 'turn_duration', durationMs: 61_234 }),
  line({ type: 'last-prompt', lastPrompt: 'the words of the last prompt', sessionId: 's' }),
  line({ type: 'attachment', attachment: { type: 'hook_success', hookName: 'Stop', content: 'done' } }),
  line({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'words handed to a running turn', commandMode: 'prompt' } }),
  JSON.stringify({ type: 'cost-state', cost: { total: 1.25 } }),
  JSON.stringify({ type: 'api-request-route', route: 'default' }),
  JSON.stringify({ type: 'mode', mode: 'normal' }),
  JSON.stringify({ type: 'atis-latch', latched: true }),
  JSON.stringify({ type: 'permission-mode', permissionMode: 'default' }),
  JSON.stringify({ type: 'tools-used', tools: ['Bash'] }),
  line({ type: 'queue-operation', operation: 'enqueue', content: 'also this' }),
  line({ type: 'queue-operation', operation: 'dequeue' }),
  JSON.stringify({ type: 'custom-title', customTitle: 'a title' }),
  JSON.stringify({ type: 'api-request', requestId: 'r' }),
  JSON.stringify({ type: 'summary', summary: 'a summary', leafUuid: 'u1' }),
  JSON.stringify({ type: 'file-history-snapshot', messageId: 'm', snapshot: {} }),
  line({ type: 'progress', data: { type: 'hook_progress' } }),
  JSON.stringify({ type: 'call-started', callId: 'c' }),
  JSON.stringify({ type: 'api-request-blob', requestId: 'r', blob: 'b' }),
  JSON.stringify({ type: 'api-request-shape', requestId: 'r', shape: {} }),
  JSON.stringify({ type: 'pr-link', prNumber: 7, prUrl: 'https://example.test/pr/7' }),
  JSON.stringify({ type: 'file-history-delta', messageId: 'm', delta: {} }),
  JSON.stringify({ type: 'ai-title', aiTitle: 'a title the model gave' }),
  line({ type: 'system', subtype: 'scheduled_task_fire', content: 'a scheduled task ran' }),
  line({ type: 'system', subtype: 'informational', content: 'something to know', level: 'info' }),
  JSON.stringify({ noType: true }),
  '',
  '   '
]

/** Lines that say something: each must be told apart from the ones above. */
const SAYS: readonly string[] = [
  prompt('a new ask'),
  imagePrompt('look at this'),
  said('an answer', 'end_turn'),
  said('more of the same turn', null),
  tool('toolu_pool'),
  result('toolu_pool'),
  line({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }),
  line({ type: 'user', isMeta: true, message: { role: 'user', content: 'a meta record' } }),
  line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 9, postTokens: 3 } }),
  command('goal', 'ship it'),
  printed('Goal set: ship it'),
  printed('Set model to opus'),
  command('model', 'opus'),
  systemCommand('rename'),
  line({ type: 'assistant', isApiErrorMessage: true, error: 'overloaded', message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 529' }], stop_reason: 'stop_sequence' } }),
  '{"type":"user","message":{"role":"user","content":"cut sh'
]

const POOL: readonly string[] = [...AT_REST, ...SAYS]

/** Everything a kept answer was read from: the blocks' turn fields, the compactions, each turn's end. */
function recordsOf(lines: readonly string[]): unknown {
  const fed = lines.filter((one) => one.trim().length > 0)
  const document = parseClaudeTraceDocument([...fed])
  return {
    turns: document.blocks.map((block) => ({
      id: block.id,
      index: block.index,
      prompt: block.prompt,
      reply: block.reply,
      startedAt: block.startedAt,
      endedAt: block.endedAt,
      final: block.final,
      outcome: block.outcome,
      failure: block.failure
    })),
    markers: document.markers,
    ends: parseSessionTurns([...fed]).map((record) => ({
      uuid: record.uuid,
      index: record.index,
      prompt: record.prompt,
      reply: record.reply,
      final: record.final,
      outcome: record.outcome
    }))
  }
}

/** A session with something of everything, the lines at rest between its parts. */
function session(): string[] {
  const first = prompt('first ask')
  const parent = 'p-edit'
  return [
    systemCommand('model'),
    printed('Set model to opus'),
    first,
    AT_REST[5],
    tool('toolu_1'),
    AT_REST[11],
    result('toolu_1'),
    said('one', 'end_turn'),
    AT_REST[0],
    AT_REST[1],
    AT_REST[2],
    prompt('second ask', parent),
    prompt('second ask, sent again', parent),
    said('working on it', null),
    AT_REST[4],
    line({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }),
    AT_REST[3],
    command('goal', 'ship it'),
    AT_REST[1],
    printed('Goal set: ship it'),
    command('goal', 'ship it twice'),
    printed('Goal set: ship it twice'),
    said('on the goal', 'end_turn'),
    line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 9, postTokens: 3 } }),
    AT_REST[6],
    prompt('after the compaction'),
    said('three', null),
    AT_REST[7]
  ]
}

/** A small seeded generator, so a failure names the same lines every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('a line that keeps the turn records', () => {
  it('names what Claude Code writes at rest, and nothing that says something', () => {
    expect(AT_REST.filter((one) => !claudeLineKeepsTurnRecords(one))).toEqual([])
    expect(SAYS.filter((one) => claudeLineKeepsTurnRecords(one))).toEqual([])
  })

  it('changes no record of either parser, after every prefix of a session', () => {
    const lines = session()
    for (let cut = 0; cut <= lines.length; cut += 1) {
      const prefix = lines.slice(0, cut)
      const before = recordsOf(prefix)
      for (const [which, added] of POOL.entries()) {
        if (!claudeLineKeepsTurnRecords(added)) continue
        expect(recordsOf([...prefix, added]), `line ${which} after ${cut} lines`).toEqual(before)
      }
    }
  })

  it('changes none after three hundred sessions drawn at random either', () => {
    const next = seeded(20261225)
    for (let run = 0; run < 300; run += 1) {
      const length = 1 + Math.floor(next() * 14)
      const prefix = Array.from({ length }, () => POOL[Math.floor(next() * POOL.length)])
      const before = recordsOf(prefix)
      for (const [which, added] of POOL.entries()) {
        if (!claudeLineKeepsTurnRecords(added)) continue
        expect(recordsOf([...prefix, added]), `run ${run}, line ${which}`).toEqual(before)
      }
    }
  })

  it('is said of a whole run of them: the records after many are the records before any', () => {
    const lines = session()
    for (let cut = 0; cut <= lines.length; cut += 1) {
      const prefix = lines.slice(0, cut)
      expect(recordsOf([...prefix, ...AT_REST, ...AT_REST]), `after ${cut} lines`).toEqual(recordsOf(prefix))
    }
  })

  it('is not said of a line that changes a record: every such line of the pool is told apart', () => {
    // The other direction, so the statement cannot be made true by keeping nothing
    // and cannot be loosened without this failing: whatever changes a record anywhere
    // in the session is a line it refuses.
    const lines = session()
    const changers = new Set<number>()
    for (let cut = 0; cut <= lines.length; cut += 1) {
      const prefix = lines.slice(0, cut)
      const before = JSON.stringify(recordsOf(prefix))
      for (const [which, added] of POOL.entries()) {
        if (JSON.stringify(recordsOf([...prefix, added])) !== before) changers.add(which)
      }
    }
    expect(changers.size).toBeGreaterThan(8)
    for (const which of changers) expect(claudeLineKeepsTurnRecords(POOL[which]), `line ${which}`).toBe(false)
  })
})
