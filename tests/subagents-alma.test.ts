// An Alma card's subagents: its thread's tasks in ~/.config/alma/tasks (subagents-alma.ts).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AlmaTaskReader, almaStateOf, almaTasksOf, almaToolOf, ALMA_STALL_MS } from '../src/main/subagents-alma'

const NOW = Date.parse('2026-11-29T08:00:00.000Z')
const iso = (s: number): string => new Date(NOW + s * 1000).toISOString()
const task = (id: string, over: object = {}) => ({ id, description: 'Find the slogan', prompt: 'Write ten Chinese slogans.', subagentType: 'general-purpose', agentProfileName: 'Researcher', parentThreadId: 'thread-1', status: 'completed', createdAt: iso(-60), updatedAt: iso(-10), result: { success: true, result: '**10 slogans**' }, ...over })

describe('almaTasksOf', () => {
  it('reads tasks, refusing ids that are not plain', () => {
    const tasks = almaTasksOf(JSON.stringify([task('t1'), task('../x'), { nope: 1 }]))
    expect(tasks.map((t) => [t.id, t.type, t.status, t.result])).toEqual([['t1', 'Researcher', 'completed', '**10 slogans**']])
    expect(almaTasksOf('{not json')).toEqual([])
  })
  it('reads a failed task\'s error, and a stalled one as failed', () => {
    const [failed] = almaTasksOf(JSON.stringify([task('t2', { status: 'failed', result: { success: false, result: '', error: 'Generation stopped' } })]))
    expect(failed.error).toBe('Generation stopped')
    expect(almaStateOf(failed, NOW)).toBe('failed')
    const [live] = almaTasksOf(JSON.stringify([task('t3', { status: 'running', updatedAt: iso(-30) })]))
    expect(almaStateOf(live, NOW)).toBe('running')
    expect(almaStateOf(live, NOW + ALMA_STALL_MS)).toBe('failed')
  })
})

describe('almaToolOf', () => {
  it('splits a log line into the tool, its arguments and its result', () => {
    expect(almaToolOf('✅ #2 Bash {"command":"ls"}\n→ {"stdout":"a"}')).toEqual({ tool: 'Bash', args: '{"command":"ls"}', result: '{"stdout":"a"}', failed: false })
    expect(almaToolOf('❌ #3 Read {"path":"x"}\n→ ENOENT')?.failed).toBe(true)
    expect(almaToolOf('Using preferred agent model')).toBeNull()
  })
})

describe('AlmaTaskReader', () => {
  it('lists the thread\'s tasks with their newest action, and builds a task\'s transcript', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'alma-tasks-'))
    mkdirSync(path.join(dir, 'logs'))
    writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify([task('t1'), task('t2', { parentThreadId: 'other' }), task('t3', { status: 'running', updatedAt: iso(-5), result: null })]))
    writeFileSync(path.join(dir, 'logs', 't3.jsonl'), ['{"role":"system","content":"Using model"}', JSON.stringify({ role: 'tool', content: '✅ #1 Bash {"command":"rg slogan"}\n→ {"stdout":""}' })].join('\n') + '\n')
    const reader = new AlmaTaskReader(dir)
    const subs = await reader.read('thread-1', NOW)
    expect(subs.map((s) => [s.id, s.state, s.latest])).toEqual([['t1', 'done', '**10 slogans**'], ['t3', 'running', 'Bash {"command":"rg slogan"}']])
    const block = await reader.block('t3', NOW)
    expect(block).toMatchObject({ prompt: 'Write ten Chinese slogans.', final: false, activity: [{ tool: 'Bash', args: '{"command":"rg slogan"}' }] })
    expect((await reader.block('t1', NOW))?.reply).toBe('**10 slogans**')
    expect(await reader.block('missing', NOW)).toBeNull()
  })
})
