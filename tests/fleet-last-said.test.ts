import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { buildFleet, type FleetInput } from '../src/main/fleet/build'
import { claudeFileLastSaid, claudeLastSaid, createLastSaidBook, lastSaidReader, type LastSaid } from '../src/main/fleet/last-said'
import { claudeWatchFile } from '../src/main/claude-fork'
import type { TerminalNodeData } from '../src/shared/model'
import { isNoisePrompt } from '../src/shared/session-turns'
import type { StreamService } from '../src/main/stream-service'
import { terminal } from './fleet-fixture'

const at = (s: number): string => new Date(1_800_000_000_000 + s * 1000).toISOString()
const ms = (s: number): number => 1_800_000_000_000 + s * 1000
const said = (s: number, text: string, extra = {}): string =>
  JSON.stringify({ type: 'assistant', timestamp: at(s), message: { content: [{ type: 'text', text }] }, ...extra })
const tool = (s: number, size = 2): string =>
  JSON.stringify({ type: 'user', timestamp: at(s), message: { content: [{ type: 'tool_result', content: 'x'.repeat(size) }] } })
const asked = (s: number, text: string, extra = {}): string => JSON.stringify({ type: 'user', timestamp: at(s), message: { content: text }, ...extra })
const node = (id: string, command = 'claude'): TerminalNodeData => terminal(id, id, command) as TerminalNodeData

describe('the last message of a Claude transcript', () => {
  it('is the last thing the agent said, not its tools nor a subagent', () => {
    const rows = [asked(1, 'go'), said(2, 'First.'), said(3, 'Second.'), tool(4), said(5, 'a child', { isSidechain: true })]
    expect(claudeLastSaid(rows.join('\n'))).toEqual({ at: ms(3), text: 'Second.' })
  })
  it('is the prompt while nothing was said to it', () => {
    expect(claudeLastSaid([said(1, 'Old.'), asked(2, '[from: Lead] look'), tool(3)].join('\n'))).toEqual({ at: ms(2), text: '[from: Lead] look', prompt: true })
  })
  it('passes over notices, commands, meta rows and a torn last line', () => {
    const rows = [said(1, 'Answer.'), asked(2, '<task-notification>done</task-notification>'), asked(3, '/model opus'), asked(4, 'hidden', { isMeta: true }), '{"type":"user","text']
    expect(claudeLastSaid(rows.join('\n'))).toEqual({ at: ms(1), text: 'Answer.' })
  })
  it('says a turn its person stopped, until they say something else', () => {
    const stop = (s: number, tail = ''): string => asked(s, '', { message: { content: [{ type: 'text', text: `[Request interrupted by user${tail}]` }] } })
    expect(claudeLastSaid([asked(1, 'go'), said(2, 'Step 1.'), stop(3)].join('\n'))).toEqual({ at: ms(2), text: 'Step 1.', stopped: true })
    expect(claudeLastSaid([said(0, 'Old.'), asked(1, 'go'), tool(2), stop(3, ' for tool use')].join('\n'))).toEqual({ at: ms(1), text: 'go', prompt: true, stopped: true })
    expect(claudeLastSaid([said(2, 'Step 1.'), stop(3), asked(4, 'go on')].join('\n'))).toEqual({ at: ms(4), text: 'go on', prompt: true })
    expect(claudeLastSaid([said(2, 'Step 1.'), stop(3), asked(4, 'go on'), said(5, 'Done.')].join('\n'))).toEqual({ at: ms(5), text: 'Done.' })
  })
  it('takes a person who pastes the line and asks about it at their word', () => {
    const pasted = '[Request interrupted by user]\nwhat does this mean?'
    expect(claudeLastSaid([said(1, 'Done.'), asked(2, pasted)].join('\n'))).toEqual({ at: ms(2), text: pasted, prompt: true })
    expect(isNoisePrompt(pasted)).toBe(false)
    expect(isNoisePrompt('[Request interrupted by user for tool use]\n')).toBe(true)
  })
  it('is found behind a long run of tool output', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-said-')), 's.jsonl')
    writeFileSync(file, [said(1, 'Far back.'), tool(2, 400_000), ''].join('\n'))
    expect(await claudeFileLastSaid(file)).toEqual({ at: ms(1), text: 'Far back.' })
    appendFileSync(file, `${said(3, 'Now.')}\n`)
    expect(await claudeFileLastSaid(file)).toEqual({ at: ms(3), text: 'Now.' })
  })
  it('is found however far back a turn of tools alone has left it', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-said-')), 's.jsonl')
    // Rows that straddle the pieces, one of them longer than a piece.
    const tools = [tool(3, 5_000_000), tool(4, 9_000_000), tool(5, 5_000_000)]
    writeFileSync(file, [asked(1, 'go'), said(2, 'Very far back.'), ...tools, ''].join('\n'))
    expect(await claudeFileLastSaid(file)).toEqual({ at: ms(2), text: 'Very far back.' })
    // The message's own row lies across two pieces.
    const across = said(2, 'Across. '.repeat(200))
    writeFileSync(file, [across, tool(3, 8 * 1024 * 1024 - 1_000), ''].join('\n'))
    expect((await claudeFileLastSaid(file))?.at).toBe(ms(2))
  })
  it('is kept while the transcript grows by tools, and moves with the next words, torn or whole', async () => {
    const projects = mkdtempSync(path.join(tmpdir(), 'cookrew-said-'))
    vi.stubEnv('HOME', projects)
    vi.stubEnv('USERPROFILE', projects) // the home folder on Windows
    try {
      const card = { ...node('grow'), cwd: '/w', claudeSessionId: '7a0a3652-dd19-4c9c-aa8f-825b767734de' } as TerminalNodeData
      const file = claudeWatchFile(card)!
      expect(file.startsWith(projects)).toBe(true)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, `${said(1, 'Before.')}\n`)
      const read = lastSaidReader(undefined)
      expect(await read(card)).toEqual({ at: ms(1), text: 'Before.' })
      appendFileSync(file, `${tool(2, 5_000)}\n`)
      expect(await read(card)).toEqual({ at: ms(1), text: 'Before.' })
      const next = said(3, 'After.')
      appendFileSync(file, next.slice(0, 40))
      expect(await read(card)).toEqual({ at: ms(1), text: 'Before.' })
      appendFileSync(file, `${next.slice(40)}\n`)
      expect(await read(card)).toEqual({ at: ms(3), text: 'After.' })
      // The stop is a row of its own after words already held.
      appendFileSync(file, `${asked(4, '[Request interrupted by user]')}\n`)
      expect(await read(card)).toEqual({ at: ms(3), text: 'After.', stopped: true })
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('comes from the stream for another harness: its last paragraph', async () => {
    const tailState = async () => ({ block: { prompt: 'go', reply: 'First.\n\nLast one.', startedAt: 1, endedAt: 9 } })
    const read = lastSaidReader({ tailState } as unknown as Pick<StreamService, 'tailState'>)
    expect(await read(node('c', 'codex'))).toEqual({ at: 9, text: 'Last one.' })
  })
})

describe('the book of last messages', () => {
  it('reads a card when first seen and when its phase moves, and not otherwise', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let clock = 0
      let words: LastSaid = { at: 1, text: 'one' }
      const read = vi.fn(async () => words)
      const book = createLastSaidBook(read, () => clock)
      const changed = vi.fn()
      book.onChange(changed)
      const a = node('a')
      book.see([{ node: a, phase: 'idle' }])
      await vi.waitFor(() => expect(book.held().get('a')).toEqual(words))
      book.see([{ node: a, phase: 'idle' }])
      expect(read).toHaveBeenCalledTimes(1)
      words = { at: 2, text: 'two' }
      book.see([{ node: a, phase: 'thinking' }])
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
      vi.advanceTimersByTime(3_000) // the second look, for a line written late
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
      expect(changed).toHaveBeenCalledTimes(2)
      clock = 31_000 // a running turn's words are read again
      book.see([{ node: a, phase: 'thinking' }])
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4))
      words = { ...words, stopped: true } // the same message, its turn stopped after it
      book.see([{ node: a, phase: 'replied' }])
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3))
      book.see([])
      expect(book.held().size).toBe(0)
      book.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the fleet row', () => {
  it('carries the message, scrubbed and cut, over the ledger that knows an older one', () => {
    const input: FleetInput = {
      workspaces: [{ meta: { id: 'w1', name: 'One', dir: '/w', dirs: ['/w'], icon: '' }, state: { name: 'One', dir: '/w', dirs: ['/w'], nodes: [node('a'), node('b')], connections: [] } }],
      focusedWorkspaceId: 'w1',
      live: new Map(),
      probe: new Map(),
      ledger: new Map([['a', [{ index: 1, prompt: 'p', reply: 'Days old', startedAt: 1, endedAt: 2 }]]]),
      tuning: () => null,
      harnessOf: () => 'claude',
      memory: new Map(),
      now: 0,
      lastSaid: new Map<string, LastSaid>([
        ['a', { at: 50, text: '## Done\nmore' }],
        ['b', { at: 60, text: '[from: Lead]\nlook at it', prompt: true, stopped: true }]
      ])
    }
    const [a, b] = buildFleet(input).workspaces[0].agents
    expect(a).toMatchObject({ saidAt: 50, said: 'Done' })
    expect('saidBy' in a).toBe(false)
    expect(b).toMatchObject({ saidAt: 60, said: '[from: Lead] look at it', saidBy: 'prompt', stopped: true })
    expect('stopped' in a).toBe(false)
  })
})
