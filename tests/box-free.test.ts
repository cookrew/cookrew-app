// A blocking `cookrew ask` pasted its prompt behind words a person was still typing in the same
// box, and both went as one prompt (measured 2026-12-25). It waits for the box, as --no-wait does.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { boxRefusal, boxTaken, dropOldMark, waitForBox, type BoxDeps, type OldMarkDeps } from '../src/main/box-free'
import { cmdAsk, type SocketServerDeps } from '../src/main/socket-server'
import { WorkspaceStore } from '../src/main/store'
import type { CliRequest, TerminalNodeData } from '../src/shared/model'

const RULE = '─'.repeat(60)
const HINT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const EMPTY = ['⏺ ready', '', RULE, '❯\u00a0', RULE, HINT].join('\n')
const DRAFT = ['⏺ ready', '', RULE, '❯\u00a0half a thought', RULE, HINT].join('\n')

const boxOf = (over: Partial<BoxDeps>): BoxDeps => ({
  composing: () => false,
  draft: () => false,
  screen: async () => EMPTY,
  wordsLeft: () => false,
  ...over
})

describe('boxTaken', () => {
  it('is yes while keys typed there wait for their Enter', async () => {
    expect(await boxTaken('a', boxOf({ composing: () => true, draft: () => true }))).toBe(true)
  })

  it('asks the pane when only an old mark says so', async () => {
    const mark = { composing: () => true }
    expect(await boxTaken('a', boxOf(mark))).toBe(false)
    expect(await boxTaken('a', boxOf({ ...mark, screen: async () => DRAFT }))).toBe(true)
    // Codex draws no box this can read, empty or not; and there may be no pane to read.
    for (const screen of ['› Ask Codex to do anything\n\n  ? for shortcuts', null]) {
      expect(await boxTaken('a', boxOf({ ...mark, screen: async () => screen }))).toBe('unread')
    }
  })

  it('is yes for words that were sent and never left, and for a key typed while the pane was read', async () => {
    expect(await boxTaken('a', boxOf({ wordsLeft: () => true }))).toBe(true)
    let typed = false
    const deps = boxOf({
      composing: () => typed,
      draft: () => typed,
      screen: async () => {
        typed = true
        return EMPTY
      }
    })
    expect(await boxTaken('a', deps)).toBe(true)
  })

  it('is no for an empty box nobody is typing in', async () => {
    expect(await boxTaken('a', boxOf({}))).toBe(false)
  })
})

describe('dropOldMark', () => {
  const run = async (over: Partial<OldMarkDeps>): Promise<{ dropped: boolean; drops: number }> => {
    let drops = 0
    const deps: OldMarkDeps = {
      marked: () => true, held: () => false, draft: () => false, screen: async () => EMPTY, gone: async () => false,
      drop: () => void (drops += 1), ...over
    }
    return { dropped: await dropOldMark('a', deps), drops }
  }

  it('drops the mark over a box that reads empty, and over a pane that is gone', async () => {
    expect(await run({})).toEqual({ dropped: true, drops: 1 })
    expect(await run({ screen: async () => null, gone: async () => true })).toEqual({ dropped: true, drops: 1 })
  })

  it('keeps it over text, a box that cannot be read, counted keys and a submission on its way', async () => {
    const kept = { dropped: false, drops: 0 }
    expect(await run({ screen: async () => DRAFT })).toEqual(kept)
    expect(await run({ screen: async () => '$ ls' })).toEqual(kept)
    expect(await run({ screen: async () => null })).toEqual(kept)
    expect(await run({ draft: () => true })).toEqual(kept)
    expect(await run({ held: () => true })).toEqual(kept)
    let typed = false
    expect(await run({ draft: () => typed, screen: async () => ((typed = true), EMPTY) })).toEqual(kept)
  })
})

describe('waitForBox', () => {
  it('waits until the words are gone, and gives up at its limit', async () => {
    let clock = 0
    const wait = { limitMs: 3000, everyMs: 1000, now: () => clock, sleep: async (ms: number) => void (clock += ms) }
    expect(await waitForBox(async () => clock < 2000, wait)).toBe('free')
    expect(clock).toBe(2000)
    clock = 0
    expect(await waitForBox(async () => true, wait)).toBe('taken')
  })
})

// An old mark on an agent whose box cannot be read held a blocking ask for ten minutes, and then
// said the person had words there, which nobody knew (review, 2026-12-25).
describe('a box nobody can read', () => {
  it('is waited for a short time only, and is not said to hold words', async () => {
    let clock = 0
    const wait = { now: () => clock, sleep: async (ms: number) => void (clock += ms) }
    expect(await waitForBox(async () => 'unread', wait)).toBe('unread')
    expect(clock).toBe(15_000)
    // Read after all, the words are the person's: the long wait again.
    clock = 0
    expect(await waitForBox(async () => (clock < 10_000 ? 'unread' : true), wait)).toBe('taken')
    expect(clock).toBe(600_000)
    expect(boxRefusal('X', 'unread')).toContain('may have unsent words')
    expect(boxRefusal('X', 'taken')).toContain('has unsent words')
  })
})

describe('cookrew ask, waiting for its answer', () => {
  it("types nothing while the person's words stand in the box, and says so", async () => {
    const store = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-box-')), 'data'))
    const terminal = (id: string, name: string): TerminalNodeData => ({
      kind: 'terminal', id, name, preset: 'Claude Code', command: 'claude', cwd: '/tmp', orch: false, role: null,
      position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
    })
    const me = store.addNode(terminal('t1', 'Finch')) as TerminalNodeData
    store.addNode(terminal('t2', 'X'))
    const touched = vi.fn(() => {
      throw new Error('the pane was used')
    })
    const session = { terminalId: 't2', fullText: touched, write: touched }
    const deps = {
      store,
      agents: { list: () => [], lookup: () => undefined },
      ptys: { get: () => session },
      wakeAgent: async () => session,
      boxTaken: async () => true,
      boxWait: { limitMs: 0 },
      turns: { turnCountOf: () => 0, phaseOf: () => 'idle', history: () => [], historyCount: () => 0 }
    } as unknown as SocketServerDeps
    const request = { id: 'r', cmd: 'ask', args: ['X', 'hello'], flags: {}, terminalId: me.id } as CliRequest
    await expect(cmdAsk(request, deps)).rejects.toThrow(/X: busy — .*nothing was typed/)
    expect(touched).not.toHaveBeenCalled()
  })
})
