// An agent's subagents, read from <session>/subagents/ (src/main/subagents.ts).
// 2026-11-29: Relay sat on "Waiting for 2 background agents to finish" and its
// card said RESTING. The records below are the shapes Claude 2.1 writes.
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  endedOnReply,
  isHumanPrompt,
  latestActionOf,
  mainSignalsOf,
  stateOf,
  SubagentReader,
  subagentFileOf,
  subagentOf,
  tokensOf,
  turnSubagents
} from '../src/main/subagents'
import { parseSubagentStreamId, runningCount, sameSubagents, subagentStreamId, type SubagentInfo } from '../src/shared/subagents'

const T0 = Date.parse('2026-11-29T00:00:00.000Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const j = (rec: object): string => JSON.stringify(rec)

const brief = (s: number, text: string): string => j({ type: 'user', isSidechain: true, timestamp: at(s), message: { role: 'user', content: text } })
const tool = (s: number, name: string, input: object, usage = { input_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50, output_tokens: 10 }): string =>
  j({ type: 'assistant', isSidechain: true, timestamp: at(s), message: { role: 'assistant', stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', name, input }] } })
const result = (s: number): string => j({ type: 'user', isSidechain: true, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } })
const reply = (s: number, text: string): string =>
  j({ type: 'assistant', isSidechain: true, timestamp: at(s), message: { role: 'assistant', stop_reason: 'end_turn', usage: { input_tokens: 1, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 300 }, content: [{ type: 'text', text }] } })
const meta = (extra: object = {}): string => j({ agentType: 'tdd-guide', description: 'Registry returns the configured node address', toolUseId: 'toolu_1', requestShape: 'background', ...extra })

const human = (s: number, text: string): string => j({ type: 'user', timestamp: at(s), origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: text } })
const notification = (s: number, id: string, status: string): string =>
  j({ type: 'user', timestamp: at(s), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>` } })

const RUNNING = [brief(10, 'Make the registry return the address.'), tool(12, 'Read', { file_path: 'registry/src/relay-pass.ts' }), result(13), tool(20, 'Bash', { command: 'npx vitest run registry/', description: 'Run the registry tests' })]
const LIVE = { processStartedAt: T0 }

describe('subagentOf', () => {
  it('reads type, description, times, tokens and the newest action', () => {
    const info = subagentOf('a467fb5', meta(), RUNNING, LIVE)
    expect(info).toEqual({
      id: 'a467fb5',
      type: 'tdd-guide',
      description: 'Registry returns the configured node address',
      background: true,
      state: 'running',
      startedAt: T0 + 10_000,
      lastAt: T0 + 20_000,
      tokens: 1062,
      latest: 'Bash Run the registry tests'
    })
  })

  it('is done when the meta says finished, or its last record ended the turn', () => {
    expect(subagentOf('a', meta({ finished: true }), RUNNING, LIVE)?.state).toBe('done')
    // Claude builds before `finished` existed: the reply that ends its turn is the only mark.
    expect(subagentOf('a', meta(), [...RUNNING, result(21), reply(30, 'All green.')], LIVE)?.state).toBe('done')
  })

  it('is not running when no live process can be running it', () => {
    expect(subagentOf('a', meta(), RUNNING, { processStartedAt: null })?.state).toBe('failed')
    // The session was resumed by a new process after it started: it died with the old one.
    expect(subagentOf('a', meta(), RUNNING, { processStartedAt: T0 + 60_000 })?.state).toBe('failed')
  })

  it('takes what the main transcript was told over everything else', () => {
    expect(subagentOf('a', meta(), RUNNING, { ...LIVE, notified: 'completed' })?.state).toBe('done')
    expect(subagentOf('a', meta({ finished: true }), RUNNING, { ...LIVE, notified: 'killed' })?.state).toBe('failed')
  })

  it('refuses a meta it cannot parse or a transcript with no timed record', () => {
    expect(subagentOf('a', '{"agentType":', RUNNING, LIVE)).toBeNull()
    expect(subagentOf('a', meta(), ['', '{"half":'], LIVE)).toBeNull()
  })

  it('falls back to a plain type and skips a half-written last line', () => {
    const info = subagentOf('a', j({ description: 'x' }), [...RUNNING, '{"type":"assist'], LIVE)
    expect(info?.type).toBe('subagent')
    expect(info?.background).toBe(false)
    expect(info?.lastAt).toBe(T0 + 20_000)
  })
})

describe('the pieces', () => {
  const recs = (lines: string[]) => lines.map((l) => JSON.parse(l))
  it('names a tool by its target, a reply by its first words', () => {
    expect(latestActionOf(recs([tool(1, 'Grep', { pattern: 'relay.cookrew.dev', path: 'src' })]))).toBe('Grep relay.cookrew.dev')
    expect(latestActionOf(recs([tool(1, 'Edit', { file_path: 'a.ts', old_string: 'x' })]))).toBe('Edit a.ts')
    expect(latestActionOf(recs([reply(1, 'Red as expected.\nNow the fix.')]))).toBe('Red as expected. Now the fix.')
    expect(latestActionOf(recs([tool(1, 'Mystery', {})]))).toBe('Mystery')
    expect(latestActionOf(recs([tool(1, 'StructuredOutput', { sourceQuality: 'primary' })]))).toBe('returned its result')
    expect(latestActionOf([])).toBe('')
    expect(latestActionOf(recs([tool(1, 'Write', { file_path: 'x'.repeat(300) })])).length).toBeLessThanOrEqual(140)
  })
  it('counts tokens as the newest reply used them', () => {
    expect(tokensOf(recs([tool(1, 'Read', { file_path: 'a' }), reply(2, 'done')]))).toBe(2301)
    expect(tokensOf([])).toBe(0)
  })
  it('knows a turn-ending reply from a tool call', () => {
    expect(endedOnReply(recs([reply(1, 'ok')]))).toBe(true)
    expect(endedOnReply(recs(RUNNING))).toBe(false)
    expect(endedOnReply([])).toBe(false)
  })
  it('state: failed or killed wins, then ended, then a live process', () => {
    expect(stateOf(true, false, 5, { processStartedAt: 0, notified: 'failed' })).toBe('failed')
    expect(stateOf(false, false, 5, { processStartedAt: 0 })).toBe('running')
    expect(stateOf(false, true, 5, { processStartedAt: 0 })).toBe('done')
  })
})

describe('the main transcript', () => {
  it('finds the owner\'s last prompt and what each subagent reported', () => {
    const lines = [human(0, 'first'), notification(5, 'old', 'completed'), human(100, 'fix the relay names'), j({ type: 'user', timestamp: at(101), message: { content: [{ type: 'tool_result', content: 'x' }] } }), notification(200, 'a467fb5', 'failed')]
    const signals = mainSignalsOf(lines)
    expect(signals.turnStart).toBe(T0 + 100_000)
    expect(signals.notified.get('a467fb5')).toBe('failed')
    expect(signals.notified.get('old')).toBe('completed')
  })
  it('tells a typed prompt from meta lines and tool results in transcripts without `origin`', () => {
    expect(isHumanPrompt({ type: 'user', message: { content: 'hello' } })).toBe(true)
    expect(isHumanPrompt({ type: 'user', message: { content: '<command-name>/clear</command-name>' } })).toBe(false)
    expect(isHumanPrompt({ type: 'user', isMeta: true, message: { content: 'hello' } })).toBe(false)
    expect(isHumanPrompt({ type: 'user', message: { content: [{ type: 'tool_result' }] } })).toBe(false)
    expect(isHumanPrompt({ type: 'user', origin: { kind: 'task-notification' }, message: { content: 'x' } })).toBe(false)
  })
})

describe('turnSubagents', () => {
  const s = (id: string, startedAt: number, state: SubagentInfo['state']): SubagentInfo => ({ id, type: 't', description: '', background: true, state, startedAt, lastAt: startedAt, tokens: 0, latest: '' })
  it('keeps every running one and the ones started this turn, oldest first', () => {
    const all = [s('late', 300, 'done'), s('old', 10, 'done'), s('still', 20, 'running'), s('now', 200, 'failed')]
    expect(turnSubagents(all, 100).map((x) => x.id)).toEqual(['still', 'now', 'late'])
    expect(turnSubagents(all, null).map((x) => x.id)).toEqual(['still'])
  })
  it('counts and compares lists', () => {
    expect(runningCount([s('a', 1, 'running'), s('b', 1, 'done')])).toBe(1)
    expect(sameSubagents([s('a', 1, 'running')], [s('a', 1, 'running')])).toBe(true)
    expect(sameSubagents([s('a', 1, 'running')], [s('a', 1, 'done')])).toBe(false)
    expect(sameSubagents([], [s('a', 1, 'done')])).toBe(false)
  })
})

describe('stream ids and files', () => {
  it('round-trips a subagent stream id and refuses anything else', () => {
    expect(parseSubagentStreamId(subagentStreamId('term-1', 'a467fb5'))).toEqual({ terminalId: 'term-1', agentId: 'a467fb5' })
    expect(parseSubagentStreamId('term-1')).toBeNull()
    expect(parseSubagentStreamId('term-1/sub/../../etc')).toBeNull()
    expect(parseSubagentStreamId('/sub/a')).toBeNull()
  })
  it('places a subagent file under the session, and never outside it', () => {
    expect(subagentFileOf('/p/sess.jsonl', 'a1')).toBe(path.join('/p/sess', 'subagents', 'agent-a1.jsonl'))
    expect(subagentFileOf('/p/sess.jsonl', '../x')).toBeNull()
  })
})

describe('SubagentReader', () => {
  function world() {
    const root = mkdtempSync(path.join(tmpdir(), 'subagents-'))
    const transcript = path.join(root, 'sess.jsonl')
    const dir = path.join(root, 'sess', 'subagents')
    writeFileSync(transcript, [human(5, 'go'), ''].join('\n'))
    return { root, transcript, dir }
  }

  it('reads nothing for a session that never had a subagent', async () => {
    const { transcript } = world()
    expect(await new SubagentReader().read(transcript, T0)).toEqual([])
  })

  it('reads this turn\'s subagents and follows them as they write', async () => {
    const { transcript, dir } = world()
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'agent-a1.meta.json'), meta())
    writeFileSync(path.join(dir, 'agent-a1.jsonl'), RUNNING.join('\n') + '\n')
    writeFileSync(path.join(dir, 'agent-b2.meta.json'), meta({ agentType: 'Explore' }))
    writeFileSync(path.join(dir, 'agent-b2.jsonl'), [brief(30, 'look'), reply(40, 'Found it.')].join('\n') + '\n')
    // a stray file and a meta without a transcript are skipped
    writeFileSync(path.join(dir, 'notes.txt'), 'x')
    writeFileSync(path.join(dir, 'agent-c3.meta.json'), meta())
    const reader = new SubagentReader()
    const first = await reader.read(transcript, T0)
    expect(first.map((s) => [s.id, s.type, s.state])).toEqual([['a1', 'tdd-guide', 'running'], ['b2', 'Explore', 'done']])
    appendFileSync(path.join(dir, 'agent-a1.jsonl'), [result(21), reply(50, 'Green.')].join('\n') + '\n')
    const second = await reader.read(transcript, T0)
    expect(second[0].state).toBe('done')
    expect(second[0].latest).toBe('Green.')
  })

  it('drops last turn\'s finished subagents once the owner prompts again', async () => {
    const { transcript, dir } = world()
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'agent-a1.meta.json'), meta({ finished: true }))
    writeFileSync(path.join(dir, 'agent-a1.jsonl'), [brief(10, 'x'), reply(20, 'ok')].join('\n') + '\n')
    const reader = new SubagentReader()
    expect(await reader.read(transcript, T0)).toHaveLength(1)
    appendFileSync(transcript, human(60, 'next thing') + '\n')
    expect(await reader.read(transcript, T0)).toEqual([])
  })
})

describe('SubagentReader on a long turn', () => {
  it('finds a prompt megabytes back, then reads only what is appended', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'subagents-long-'))
    const transcript = path.join(root, 'sess.jsonl')
    const dir = path.join(root, 'sess', 'subagents')
    mkdirSync(dir, { recursive: true })
    // 2 MB of tool output after the prompt: the first 512 KB read cannot see it.
    const noise = j({ type: 'user', timestamp: at(8), message: { content: [{ type: 'tool_result', content: 'x'.repeat(4000) }] } })
    writeFileSync(transcript, [human(5, 'go'), ...Array.from({ length: 520 }, () => noise), ''].join('\n'))
    writeFileSync(path.join(dir, 'agent-a1.meta.json'), meta({ finished: true }))
    writeFileSync(path.join(dir, 'agent-a1.jsonl'), [brief(10, 'x'), reply(20, 'ok')].join('\n') + '\n')
    const reader = new SubagentReader()
    expect((await reader.read(transcript, T0)).map((s) => s.id)).toEqual(['a1'])
    // A half-written line is held back until it ends.
    appendFileSync(transcript, human(60, 'next').slice(0, 30))
    expect(await reader.read(transcript, T0)).toHaveLength(1)
    appendFileSync(transcript, human(60, 'next').slice(30) + '\n')
    expect(await reader.read(transcript, T0)).toEqual([])
  })
})

describe('a foreground subagent ends when its Agent call comes back', () => {
  const result = (s: number, toolUseId: string, isError: boolean, status = 'completed'): string =>
    j({ type: 'user', timestamp: at(s), toolUseResult: { status, agentId: 'x' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content: 'r' }] } })

  it('reads a returned call as done, an interrupted one as failed, a background launch as nothing', () => {
    const signals = mainSignalsOf([result(10, 'toolu_ok', false), result(11, 'toolu_esc', true), result(12, 'toolu_bg', false, 'async_launched')])
    expect(signals.returned.get('toolu_ok')).toBe('completed')
    expect(signals.returned.get('toolu_esc')).toBe('failed')
    expect(signals.returned.has('toolu_bg')).toBe(false)
  })

  it('stops a foreground subagent that was interrupted from reading running for ever', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'subagents-fg-'))
    const transcript = path.join(root, 'sess.jsonl')
    const dir = path.join(root, 'sess', 'subagents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(transcript, [human(5, 'go'), ''].join('\n'))
    writeFileSync(path.join(dir, 'agent-fg.meta.json'), j({ agentType: 'Explore', description: 'x', toolUseId: 'toolu_fg' }))
    writeFileSync(path.join(dir, 'agent-fg.jsonl'), RUNNING.join('\n') + '\n')
    const reader = new SubagentReader()
    expect((await reader.read(transcript, T0))[0].state).toBe('running')
    appendFileSync(transcript, result(30, 'toolu_fg', true) + '\n')
    expect((await reader.read(transcript, T0))[0].state).toBe('failed')
  })

  it('a background subagent ignores the result of the call that launched it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'subagents-bg-'))
    const transcript = path.join(root, 'sess.jsonl')
    const dir = path.join(root, 'sess', 'subagents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(transcript, [human(5, 'go'), result(9, 'toolu_1', false), ''].join('\n'))
    writeFileSync(path.join(dir, 'agent-bg.meta.json'), meta())
    writeFileSync(path.join(dir, 'agent-bg.jsonl'), RUNNING.join('\n') + '\n')
    expect((await new SubagentReader().read(transcript, T0))[0].state).toBe('running')
  })

  it('forgets a session it was told to, so a later read starts clean', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'subagents-forget-'))
    const transcript = path.join(root, 'sess.jsonl')
    const dir = path.join(root, 'sess', 'subagents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(transcript, [human(5, 'go'), ''].join('\n'))
    writeFileSync(path.join(dir, 'agent-a.meta.json'), meta())
    writeFileSync(path.join(dir, 'agent-a.jsonl'), RUNNING.join('\n') + '\n')
    const reader = new SubagentReader()
    await reader.read(transcript, T0)
    const held = reader as unknown as { subs: Map<string, unknown>; mains: Map<string, unknown> }
    expect(held.subs.size).toBe(1)
    reader.forget(transcript)
    expect(held.subs.size).toBe(0)
    expect(held.mains.size).toBe(0)
  })
})

describe('a workflow run (/deep-research) is one child of its card', () => {
  const started = (agentId: string, label: string, phase: string): string => j({ type: 'started', key: 'k', agentId, label, phase })
  const result = (agentId: string): string => j({ type: 'result', key: 'k', agentId, result: { ok: true } })

  it('reads the journal: who started, in which phase, and who finished', async () => {
    const { journalOf } = await import('../src/main/subagents')
    const jn = journalOf([j({ type: 'launched' }), started('a1', 'scope', 'Scope'), result('a1'), started('a2', 'fetch:x', 'Fetch'), j({ type: 'failed', agentId: 'a3' }), '{"half'])
    expect(jn.started.map((a) => `${a.phase}:${a.label}`)).toEqual(['Scope:scope', 'Fetch:fetch:x'])
    expect([...jn.finished]).toEqual(['a1'])
    expect([...jn.failed]).toEqual(['a3'])
  })

  it('reads a script\'s name and phases, quoted either way', async () => {
    const { scriptMetaOf } = await import('../src/main/subagents')
    expect(scriptMetaOf("export const meta = {\n  name: 'deep-research',\n  description: 'Deep research',\n  phases: [{\"title\":\"Scope\",\"detail\":\"x\"},{\"title\":\"Fetch\"}],\n}\nconst A = { title: 'not a phase' }")).toEqual({ name: 'deep-research', description: 'Deep research', phases: ['Scope', 'Fetch'] })
    expect(scriptMetaOf("export const meta = {\n  name: 'x',\n  phases: [{ title: 'Read' }, { title: 'Design' }],\n}\n").phases).toEqual(['Read', 'Design'])
    expect(scriptMetaOf('const nothing = 1')).toEqual({ name: null, description: null, phases: [] })
  })

  it('follows a live run from its files, then reads its end', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'subagents-wf-'))
    const transcript = path.join(root, 'sess.jsonl')
    const run = path.join(root, 'sess', 'subagents', 'workflows', 'wf_abc-123')
    mkdirSync(run, { recursive: true })
    mkdirSync(path.join(root, 'sess', 'workflows', 'scripts'), { recursive: true })
    writeFileSync(transcript, [human(5, 'research this'), ''].join('\n'))
    writeFileSync(path.join(root, 'sess', 'workflows', 'scripts', 'deep-research-wf_abc-123.js'), "export const meta = {\n  name: 'deep-research',\n  description: 'Deep research harness',\n  phases: [{\"title\":\"Scope\"},{\"title\":\"Fetch\"}],\n}\n")
    const wfMeta = (label: string, phase: string): string => j({ agentType: 'workflow-subagent', description: label, workflowPhase: phase, requestShape: 'foreground', inWorkflowRun: true })
    writeFileSync(path.join(run, 'agent-a1.meta.json'), wfMeta('scope', 'Scope'))
    writeFileSync(path.join(run, 'agent-a1.jsonl'), [brief(10, 'scope it'), reply(20, 'Five angles.')].join('\n') + '\n')
    writeFileSync(path.join(run, 'agent-a2.meta.json'), wfMeta('fetch:alma.now', 'Fetch'))
    writeFileSync(path.join(run, 'agent-a2.jsonl'), RUNNING.join('\n') + '\n')
    writeFileSync(path.join(run, 'journal.jsonl'), [j({ type: 'launched' }), started('a1', 'scope', 'Scope'), result('a1'), started('a2', 'fetch:alma.now', 'Fetch'), ''].join('\n'))
    const reader = new SubagentReader()
    const [wf] = await reader.read(transcript, T0)
    expect(wf.id).toBe('wf_abc-123')
    expect(wf.type).toBe('deep-research')
    expect(wf.state).toBe('running')
    expect(wf.latest).toBe('Fetch · 1/2 agents done')
    expect(wf.tokens).toBe(2301 + 1062)
    expect(wf.workflow?.phases).toEqual(['Scope', 'Fetch'])
    expect(wf.workflow?.agents.map((a) => `${a.label}:${a.state}`)).toEqual(['scope:done', 'fetch:alma.now:running'])
    writeFileSync(path.join(root, 'sess', 'workflows', 'wf_abc-123.json'), j({ runId: 'wf_abc-123', status: 'completed', workflowName: 'deep-research', summary: 'Fan out, verify, report.' }))
    const [ended] = await reader.read(transcript, T0)
    expect(ended.state).toBe('done')
    expect(ended.workflow?.agents.every((a) => a.state === 'done')).toBe(true)
  })

  it('a run with no end and no live process to run it reads as stopped', async () => {
    const { workflowRunOf, journalOf } = await import('../src/main/subagents')
    const info = workflowRunOf({ runId: 'wf_x', journal: journalOf([]), facts: new Map(), ended: null, script: { name: 'deep-research', description: null, phases: [] }, bornAt: T0 }, { processStartedAt: null })
    expect(info.state).toBe('failed')
    expect(info.latest).toBe('starting')
  })

  it('opens a workflow agent\'s transcript by <runId>~<agentId>, and nothing outside it', () => {
    expect(subagentFileOf('/p/sess.jsonl', 'wf_abc-123~a1')).toBe(path.join('/p/sess', 'subagents', 'workflows', 'wf_abc-123', 'agent-a1.jsonl'))
    expect(subagentFileOf('/p/sess.jsonl', 'wf~../x')).toBeNull()
    expect(subagentFileOf('/p/sess.jsonl', 'a~b~c')).toBeNull()
    expect(parseSubagentStreamId('t/sub/wf_abc-123~a1')).toEqual({ terminalId: 't', agentId: 'wf_abc-123~a1' })
    expect(parseSubagentStreamId('t/sub/a~b~c')).toBeNull()
  })
})
