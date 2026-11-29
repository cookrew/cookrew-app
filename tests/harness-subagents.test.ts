// Every harness's subagents behind one face (harness-subagents.ts), the sweep that reads them, and the stream that opens them.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HarnessSubagents, RECENT_MS, recentSubagents } from '../src/main/harness-subagents'
import { AlmaTaskReader } from '../src/main/subagents-alma'
import { SubagentSweep } from '../src/main/subagent-sweep'
import { createStreamService } from '../src/main/stream-service'
import { TraceReader } from '../src/main/trace'
import { WorkspaceStore } from '../src/main/store'
import { subagentStreamId, type SubagentInfo } from '../src/shared/subagents'

const NOW = Date.parse('2026-11-29T08:00:00.000Z')
const sub = (id: string, state: SubagentInfo['state'], lastAt: number): SubagentInfo => ({ id, type: 't', description: '', background: true, state, startedAt: lastAt - 1000, lastAt, tokens: 0, latest: '' })

describe('recentSubagents', () => {
  it('keeps the running ones and those that ended within the window', () => {
    const all = [sub('run', 'running', NOW - 2 * RECENT_MS), sub('fresh', 'done', NOW - 60_000), sub('old', 'done', NOW - RECENT_MS - 1)]
    expect(recentSubagents(all, NOW).map((s) => s.id)).toEqual(['run', 'fresh'])
  })
})

describe('the sweep reads every harness', () => {
  it('sends a Claude card to the Claude reader and another harness\'s card to its own', async () => {
    const read: string[] = []
    const said: string[] = []
    const sweep = new SubagentSweep({
      cards: () => [{ id: 'claude-card', cwd: '/w', sessionId: 's1' }, { id: 'codex-card', cwd: '/w', sessionId: '/r.jsonl', harness: 'codex' }],
      holders: () => [],
      locate: (_cwd, sid) => `/w/${sid}.jsonl`,
      read: async (transcript) => (read.push(`claude ${transcript}`), []),
      readOther: async (card) => (read.push(`${card.harness} ${card.sessionId}`), [sub('c1', 'running', NOW)]),
      announce: (row) => said.push(`${row.terminalId}:${row.subagents.length}`)
    })
    await sweep.tick()
    expect(read).toEqual(['claude /w/s1.jsonl', 'codex /r.jsonl'])
    expect(said).toEqual(['codex-card:1'])
  })
})

describe('an Alma task opens as a built transcript through the one stream service', () => {
  it('names a synthetic file, builds it, and watches the task list for it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'alma-stream-'))
    mkdirSync(path.join(dir, 'logs'))
    writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify([{ id: 't1', description: 'Slogans', prompt: 'Write slogans.', parentThreadId: 'th', status: 'completed', createdAt: new Date(NOW - 60_000).toISOString(), updatedAt: new Date(NOW - 1000).toISOString(), result: { success: true, result: 'Ten slogans.' } }]))
    writeFileSync(path.join(dir, 'logs', 't1.jsonl'), JSON.stringify({ role: 'tool', content: '✅ #1 WebSearch {"q":"x"}\n→ ok' }) + '\n')
    const subs = new HarnessSubagents(undefined, new AlmaTaskReader(dir))
    const entry = subs.streamOf('alma', 't1')
    expect(entry).toEqual({ file: 'alma-task:t1', kind: 'alma', synthetic: true })
    expect(subs.watchFileOf('alma-task:t1')).toBe(path.join(dir, 'tasks.json'))
    expect(subs.streamOf('alma', '../x')).toBeNull()
    const store = new WorkspaceStore(mkdtempSync(path.join(tmpdir(), 'alma-ws-')))
    const traces = new TraceReader(store, {})
    const id = subagentStreamId('card', 't1')
    const service = createStreamService({
      nodeOf: () => null,
      documentOf: async (file, kind) => (await subs.documentOf(file)) ?? traces.documentOf(file, kind),
      subagentFile: () => entry,
      markOptions: { dir: mkdtempSync(path.join(tmpdir(), 'alma-marks-')) },
      stateOptions: { dir: mkdtempSync(path.join(tmpdir(), 'alma-state-')) },
      chainCoalesceMs: 0
    })
    const tail = await service.tailState(id)
    expect(tail.block?.prompt).toBe('Write slogans.')
    expect(tail.block?.reply).toBe('Ten slogans.')
    expect(tail.block?.activity.map((a) => a.tool)).toEqual(['WebSearch'])
    expect(tail.final).toBe(true)
  })
})
