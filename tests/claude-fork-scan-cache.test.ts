// Perf 2026-12-20: the live daemon's RSS went 180 → 940 MB and its CPU past
// 100% at the same second of every minute. The idle-sleep sweep asks
// canRestoreExact of every card; a card whose stored id has no file scored
// the newest 8 transcripts of its project dir by reading each one whole, and
// followed continuation markers by reading 16 MB backwards — every minute.
// Both answers are now remembered per file and extended only by what was
// appended. These cases are what that memory must still get right.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { claudeProjectSlug } from '../src/shared/claude-fork'
import type { TurnRecord } from '../src/shared/turn'
import { filePromptKeys, followContinuedIn, resetPromptKeyScans, resolveExistingClaudeSession } from '../src/main/claude-fork'

const CWD = '/work/repo'
const A = '413c8c39-60cf-4d5a-8fb2-961f1445bfee'
const B = '176cfe9f-a225-40c9-b6c1-fa7c6d27af16'
const C = '9703d0f7-1057-43aa-80d9-c467077ed119'
const STALE = '00000000-0000-4000-8000-000000000000'

const prompt = (sid: string, text: string): string =>
  JSON.stringify({ type: 'user', uuid: `u-${text}`, sessionId: sid, message: { role: 'user', content: text }, timestamp: '2026-12-20T03:00:00.000Z' })
const marker = (from: string, to: string): string => JSON.stringify({ type: 'continued-in', sessionId: from, continuedInSessionId: to })
const turns = (...prompts: string[]): TurnRecord[] => prompts.map((p, index) => ({ index, prompt: p }) as unknown as TurnRecord)

function project(): { projectsDir: string; file: (sid: string) => string } {
  const projectsDir = mkdtempSync(path.join(tmpdir(), 'cookrew-scan-cache-'))
  const dir = path.join(projectsDir, claudeProjectSlug(CWD))
  mkdirSync(dir, { recursive: true })
  return { projectsDir, file: (sid) => path.join(dir, `${sid}.jsonl`) }
}

const resolve = (projectsDir: string, t: TurnRecord[]): string | null =>
  resolveExistingClaudeSession({ command: 'claude', cwd: CWD, storedId: STALE, turns: t, projectsDir })

describe('session discovery by remembered prompt keys', () => {
  beforeEach(() => resetPromptKeyScans())

  it('a prompt appended after the first ask moves the match to that file', () => {
    const { projectsDir, file } = project()
    writeFileSync(file(A), `${prompt(A, 'fix the login page')}\n`)
    writeFileSync(file(B), `${prompt(B, 'something else')}\n`)
    expect(resolve(projectsDir, turns('add a dark mode'))).toBeNull()
    appendFileSync(file(B), `${prompt(B, 'add a dark mode')}\n`)
    expect(resolve(projectsDir, turns('add a dark mode'))).toBe(B)
  })

  it('a last line with no newline yet counts now, and once finished', () => {
    const { file } = project()
    writeFileSync(file(A), prompt(A, 'half written'))
    expect(filePromptKeys(file(A)).has('half written')).toBe(true)
    appendFileSync(file(A), `\n${prompt(A, 'next one')}\n`)
    const keys = filePromptKeys(file(A))
    expect(keys.has('half written')).toBe(true)
    expect(keys.has('next one')).toBe(true)
  })

  it('a file replaced by a shorter one is read again from the start', () => {
    const { file } = project()
    writeFileSync(file(A), `${prompt(A, 'old prompt')}\n${JSON.stringify({ type: 'user', pad: 'p'.repeat(4096) })}\n`)
    expect(filePromptKeys(file(A)).has('old prompt')).toBe(true)
    writeFileSync(file(A), `${prompt(A, 'new')}\n`)
    const keys = filePromptKeys(file(A))
    expect(keys.has('old prompt')).toBe(false)
    expect(keys.has('new')).toBe(true)
  })

  it('tool results and meta records are not prompts', () => {
    const { file } = project()
    writeFileSync(
      file(A),
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } }),
        JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'the "user" said' }] } }),
        prompt(A, 'Real   Prompt')
      ].join('\n') + '\n'
    )
    expect([...filePromptKeys(file(A))]).toEqual(['real prompt'])
  })

  it('109 MB of candidates: the second sweep reads nothing again, memory stays flat', () => {
    const { projectsDir, file } = project()
    const pad = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(8 * 1024) }] } })}\n`
    const block = pad.repeat(Math.ceil((1024 * 1024) / pad.length))
    const ids = Array.from({ length: 8 }, (_, i) => `aaaaaaaa-0000-4000-8000-00000000000${i}`)
    for (const id of ids) {
      writeFileSync(file(id), `${prompt(id, `ask ${id}`)}\n`)
      for (let i = 0; i < 13; i++) appendFileSync(file(id), block)
    }
    // Heap, not RSS: this process just wrote 109 MB itself. Reading whole files
    // held every line as a string — the heap is where that showed.
    const before = process.memoryUsage().heapUsed
    expect(resolve(projectsDir, turns(`ask ${ids[3]}`))).toBe(ids[3])
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(32 * 1024 * 1024)
    const t0 = performance.now()
    for (let card = 0; card < 10; card++) expect(resolve(projectsDir, turns(`ask ${ids[5]}`))).toBe(ids[5])
    expect(performance.now() - t0).toBeLessThan(50)
    rmSync(projectsDir, { recursive: true, force: true })
  }, 60_000)
})

describe('continuation markers, remembered per file', () => {
  beforeEach(() => resetPromptKeyScans())

  it('a marker appended after a "none" answer is followed', () => {
    const { projectsDir, file } = project()
    writeFileSync(file(A), `${prompt(A, 'a')}\n`)
    writeFileSync(file(B), `${prompt(B, 'b')}\n`)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
    appendFileSync(file(A), `${marker(A, B)}\n`)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
  })

  it('a known marker stands while the file only grows past it, and a newer one wins', () => {
    const { projectsDir, file } = project()
    writeFileSync(file(A), `${marker(A, B)}\n`)
    writeFileSync(file(B), `${prompt(B, 'b')}\n`)
    writeFileSync(file(C), `${prompt(C, 'c')}\n`)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
    appendFileSync(file(A), `${prompt(A, 'resumed after')}\n`)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
    appendFileSync(file(A), `${marker(A, C)}\n`)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(C)
  })
})
