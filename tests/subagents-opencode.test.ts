// An OpenCode card's subagents: child sessions in OpenCode 2's database (subagents-opencode.ts).
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { OpencodeChildReader, opencodeBlockOf, opencodeInfoOf, OPENCODE_STALL_MS, type OpencodeChildRow } from '../src/main/subagents-opencode'

const NOW = 1_795_000_000_000
const row = (over: Partial<OpencodeChildRow>): OpencodeChildRow => ({ id: 'ses_c1', title: 'Background: search cc switch', agent: 'librarian', created: NOW - 60_000, updated: NOW - 5_000, tokens: 1200, finish: null, error: null, lastType: 'tool', lastText: null, lastTool: 'webfetch', ...over })

describe('opencodeInfoOf', () => {
  it('reads a running background child and its newest tool', () => {
    expect(opencodeInfoOf(row({}), NOW)).toMatchObject({ type: 'librarian', description: 'Background: search cc switch', background: true, state: 'running', latest: 'webfetch' })
  })
  it('is done on stop, failed on an error or a stall, and drops the subagent suffix from its title', () => {
    expect(opencodeInfoOf(row({ finish: 'stop', lastType: 'text', lastText: 'All found.' }), NOW)).toMatchObject({ state: 'done', latest: 'All found.' })
    expect(opencodeInfoOf(row({ error: 'aborted' }), NOW)).toMatchObject({ state: 'failed', latest: 'stopped: aborted' })
    expect(opencodeInfoOf(row({ updated: NOW - OPENCODE_STALL_MS - 1 }), NOW).state).toBe('failed')
    expect(opencodeInfoOf(row({ title: 'Scan statuses (@explore subagent)' }), NOW)).toMatchObject({ description: 'Scan statuses', background: false })
  })
})

describe('opencodeBlockOf', () => {
  it('builds one exchange from the messages', () => {
    const rows = [
      { type: 'user', data: JSON.stringify({ text: 'Find cc-switch docs', time: { created: NOW - 50_000 } }) },
      { type: 'assistant', data: JSON.stringify({ finish: 'tool-calls', time: { created: NOW - 40_000 }, content: [{ type: 'reasoning', text: 'hm' }, { type: 'tool', name: 'webfetch', state: { status: 'completed', input: { url: 'https://x' }, output: 'README' } }] }) },
      { type: 'assistant', data: JSON.stringify({ finish: 'stop', time: { created: NOW - 30_000 }, content: [{ type: 'text', text: 'Here is the guide.' }] }) },
      { type: 'assistant', data: '{broken' }
    ]
    expect(opencodeBlockOf('ses_c1', rows, NOW, NOW - 30_000)).toMatchObject({ prompt: 'Find cc-switch docs', reply: 'Here is the guide.', final: true, activity: [{ tool: 'webfetch', args: '{"url":"https://x"}', result: 'README' }] })
    expect(opencodeBlockOf('ses_c1', [], NOW, 0)).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('OpencodeChildReader on a real database', () => {
  it('lists a session\'s children and opens one, and refuses an id that is not a session id', async () => {
    const db = path.join(mkdtempSync(path.join(tmpdir(), 'oc-')), 'opencode.db')
    const sql = [
      'create table session_v2 (id text primary key, parent_id text, title text, agent text, time_created integer, time_updated integer, tokens_input integer, tokens_output integer, tokens_cache_read integer);',
      'create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);',
      `insert into session_v2 values ('ses_p1', null, 'parent', 'build', ${NOW - 90_000}, ${NOW}, 0, 0, 0);`,
      `insert into session_v2 values ('ses_c1', 'ses_p1', 'Background: search', 'librarian', ${NOW - 60_000}, ${NOW - 1_000}, 100, 20, 5);`,
      `insert into session_message values ('m1', 'ses_c1', 'user', 0, 1, 1, '${JSON.stringify({ text: 'Search it', time: { created: NOW - 60_000 } })}');`,
      `insert into session_message values ('m2', 'ses_c1', 'assistant', 1, 1, 1, '${JSON.stringify({ finish: 'stop', time: { created: NOW - 2_000 }, content: [{ type: 'text', text: 'Found it.' }] })}');`
    ].join('\n')
    execFileSync('sqlite3', [db], { input: sql })
    const reader = new OpencodeChildReader(db)
    expect((await reader.read('ses_p1', NOW)).map((s) => [s.id, s.type, s.state, s.tokens, s.latest])).toEqual([['ses_c1', 'librarian', 'done', 125, 'Found it.']])
    expect((await reader.block('ses_c1', NOW))?.reply).toBe('Found it.')
    expect(await reader.read("ses_p1' or 1=1 --", NOW)).toEqual([])
  })
})
