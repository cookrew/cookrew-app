// A Codex card's subagents: child threads whose rollout's session_meta names the card's thread (subagents-codex.ts).
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodexChildReader, codexFactsOf, codexHeaderOf, codexStateOf, CODEX_STALL_MS } from '../src/main/subagents-codex'

const T0 = Date.parse('2026-11-29T08:00:00.000Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const j = (o: object): string => JSON.stringify(o)
const meta = (id: string, parent: string | null, nickname = 'Lovelace'): string =>
  j({ timestamp: at(0), type: 'session_meta', payload: { id, ...(parent ? { parent_thread_id: parent, source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_nickname: nickname, agent_role: null } } }, agent_nickname: nickname } : {}) } })
const ev = (s: number, type: string, extra: object = {}): string => j({ timestamp: at(s), type: 'event_msg', payload: { type, ...extra } })
const user = (s: number, text: string): string => j({ timestamp: at(s), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
const call = (s: number, name: string, args: object): string => j({ timestamp: at(s), type: 'response_item', payload: { type: 'function_call', name, arguments: JSON.stringify(args) } })
const said = (s: number, text: string): string => j({ timestamp: at(s), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })
const tokens = (s: number, n: number): string => ev(s, 'token_count', { info: { last_token_usage: { total_tokens: n }, total_token_usage: { total_tokens: n * 40 } } })

describe('codexHeaderOf', () => {
  it('reads a child\'s parent from either place Codex writes it', () => {
    expect(codexHeaderOf(meta('c1', 'p1'))).toEqual({ id: 'c1', parent: 'p1', nickname: 'Lovelace', role: null, at: T0 })
    expect(codexHeaderOf(j({ type: 'session_meta', payload: { id: 'c2', source: { subagent: { thread_spawn: { parent_thread_id: 'p2', agent_role: 'explorer' } } } } }))?.parent).toBe('p2')
    expect(codexHeaderOf(meta('p1', null))?.parent).toBeNull()
    expect(codexHeaderOf('{"type":"event_msg"}')).toBeNull()
    expect(codexHeaderOf(null)).toBeNull()
  })
})

describe('codexFactsOf and codexStateOf', () => {
  const running = [meta('c1', 'p1'), ev(1, 'task_started'), user(2, '<environment_context/>'), user(3, 'Find the relay names.'), call(4, 'exec_command', { cmd: 'rg relay src' }), tokens(5, 14_634)]
  it('reads the brief, the newest action and the tokens', () => {
    const f = codexFactsOf(running)
    expect(f).toMatchObject({ ended: null, tokens: 14_634, latest: 'exec_command rg relay src', brief: 'Find the relay names.' })
    expect(f?.startedAt).toBe(T0)
  })
  it('is done on task_complete, failed on turn_aborted, and a later turn opens it again', () => {
    expect(codexFactsOf([...running, said(6, 'Three places.'), ev(7, 'task_complete')])).toMatchObject({ ended: 'done', latest: 'Three places.' })
    expect(codexFactsOf([...running, ev(7, 'turn_aborted', { reason: 'interrupted' })])?.ended).toBe('failed')
    expect(codexFactsOf([...running, ev(7, 'task_complete'), ev(8, 'task_started')])?.ended).toBeNull()
  })
  it('a turn still open is running while the file moves, and stalled after', () => {
    const f = codexFactsOf(running)!
    expect(codexStateOf(f, T0, T0 + 60_000)).toBe('running')
    expect(codexStateOf(f, T0, T0 + CODEX_STALL_MS + 1)).toBe('failed')
  })
})

describe('CodexChildReader', () => {
  it('finds the card thread\'s children across day directories and keeps strangers out', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'codex-subs-'))
    const day = (d: Date): string => {
      const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
      mkdirSync(dir, { recursive: true })
      return dir
    }
    const now = Date.now()
    const today = day(new Date(now))
    const yesterday = day(new Date(now - 86_400_000))
    const parent = path.join(yesterday, 'rollout-2026-11-28T10-00-00-p1.jsonl')
    writeFileSync(parent, [meta('p1', null), ''].join('\n'))
    const child = path.join(today, 'rollout-2026-11-29T10-00-00-c1.jsonl')
    writeFileSync(child, [meta('c1', 'p1'), ev(1, 'task_started'), user(2, 'Find it.'), ev(3, 'task_complete'), ''].join('\n'))
    writeFileSync(path.join(today, 'rollout-other.jsonl'), [meta('c9', 'someone-else'), ev(1, 'task_started'), ''].join('\n'))
    writeFileSync(path.join(today, 'rollout-old.jsonl.zst'), 'compressed')
    utimesSync(child, new Date(now), new Date(now))
    const reader = new CodexChildReader()
    const subs = await reader.read(parent, now)
    expect(subs.map((s) => [s.id, s.type, s.state, s.description])).toEqual([['c1', 'Lovelace', 'done', 'Find it.']])
    expect(reader.fileOf('c1')).toBe(child)
  })
})
