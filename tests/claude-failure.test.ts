import { describe, expect, it } from 'vitest'
import { endedOnModelError, modelFailureOf, type ModelErrorEntry } from '../src/shared/claude-failure'
import { parseSessionTurns } from '../src/shared/session-turns'
import { parseClaudeTrace } from '../src/shared/trace-blocks'
import { claudeLastSaid } from '../src/main/fleet/last-said'

// The fields Claude Code 2.1.27x to 2.1.35x writes; every sentence here is made up.
const at = (s: number): string => new Date(Date.UTC(2026, 11, 25, 6, 0, s)).toISOString()
const user = (text: string, s: number): string => JSON.stringify({ type: 'user', uuid: `u${s}`, timestamp: at(s), message: { role: 'user', content: text } })
const said = (text: string, s: number, stop: string): string =>
  JSON.stringify({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } })
const error = (s: number, fields: Record<string, unknown>, stop = 'stop_sequence'): string =>
  JSON.stringify({ ...JSON.parse(said('It went wrong.', s, stop)), isApiErrorMessage: true, ...fields })

describe('why a Claude turn failed, from its record', () => {
  const kinds: ReadonlyArray<readonly [string, ModelErrorEntry, unknown]> = [
    ['a full conversation', { error: 'invalid_request', apiErrorParams: { context_full: 'compaction_failed' } }, { kind: 'too-long' }],
    ['a usage limit with its reset', { error: 'rate_limit', apiError: 'usage_limit_reached', apiErrorStatus: 429, quotaLimits: { status: 'rejected', resetsAt: 1797282000 } }, { kind: 'limit', resetsAt: 1797282000000 }],
    ['a usage limit without one', { error: 'rate_limit', apiError: 'model_requires_usage_credits', apiErrorStatus: 429 }, { kind: 'limit' }],
    ['too many requests', { error: 'rate_limit', apiErrorStatus: 429 }, { kind: 'busy' }],
    ['signed out', { error: 'authentication_failed', apiErrorStatus: 401 }, { kind: 'signed-out' }],
    ['a refusal that signing in does not cure', { error: 'authentication_failed', apiErrorStatus: 403 }, { kind: 'refused' }],
    ['a request it would not take', { error: 'unknown', apiErrorStatus: 400 }, { kind: 'refused' }],
    ['no line to the service', { error: 'server_error', apiError: 'connection_failed' }, { kind: 'connection' }],
    ['the service', { error: 'server_error', apiErrorStatus: 502 }, { kind: 'service' }],
    ['a record that does not say', { error: 'unknown' }, { kind: 'unknown' }]
  ]
  it.each(kinds)('%s', (_name, entry, want) => {
    expect(modelFailureOf(entry)).toEqual(want)
  })
  it('a cut Claude goes on from is no end', () => {
    expect(endedOnModelError({ type: 'assistant', isApiErrorMessage: true, message: { stop_reason: 'tool_use' } })).toBe(false)
  })
})

describe('every reader of the transcript tells it alike', () => {
  const full = { error: 'invalid_request', apiErrorParams: { context_full: 'compaction_failed' } }
  const failed = [user('go', 0), said('On it.', 1, 'tool_use'), error(2, full)]
  it('the record, the chat and the last message', () => {
    expect(parseSessionTurns(failed)[0]).toMatchObject({ outcome: 'failed', failure: { kind: 'too-long' } })
    expect(parseClaudeTrace(failed)[0]).toMatchObject({ outcome: 'failed', failure: { kind: 'too-long' } })
    expect(claudeLastSaid(failed.join('\n'))).toMatchObject({ failure: { kind: 'too-long' } })
  })
  it('the last message says when its own schedule goes on', () => {
    const wake = (s: number, input: object): string =>
      JSON.stringify({ type: 'assistant', timestamp: at(s), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `w${s}`, name: 'ScheduleWakeup', input }] } })
    const read = (...lines: string[]) => claudeLastSaid([user('go', 0), ...lines, error(20, full)].join('\n'), Date.parse(at(21)))
    expect(read(wake(1, { delaySeconds: 600 }))?.goesOnAt).toBe(Date.parse(at(601)))
    expect(read(wake(1, { delaySeconds: 10 }))).not.toHaveProperty('goesOnAt')
    expect(read(wake(1, { delaySeconds: 600 }), wake(2, { stop: true }))).not.toHaveProperty('goesOnAt')
  })
  it('a turn that went on failed no more', () => {
    const on = [...failed, said('Back.', 9, 'end_turn')]
    expect(parseSessionTurns(on)[0].failure).toBeUndefined()
    expect(parseClaudeTrace(on)[0].failure).toBeUndefined()
    expect(claudeLastSaid(on.join('\n'))?.failure).toBeUndefined()
  })
  it('an error after a finished answer takes nothing back', () => {
    const answered = [user('go', 0), said('Done.', 1, 'end_turn'), error(1, full)]
    expect(parseSessionTurns(answered)[0]).not.toHaveProperty('failure')
    expect(parseClaudeTrace(answered)[0]).not.toHaveProperty('failure')
    expect(claudeLastSaid(answered.join('\n'))).toMatchObject({ text: 'Done.' })
  })
})
