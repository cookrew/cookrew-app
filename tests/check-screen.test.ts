// `cookrew check` READS A SCREEN: IT STARTS NO AGENT, AND NEVER ANSWERS THE EMPTINESS BEFORE A SCREEN
// (socket-server.ts · cmdCheck, screenToCheck; pty.ts · hasShown).
// See postmortem/2026-12-27-cookrew-check-printed-nothing-and-sleeping-agents-were-running-again.md.
//
// Seen 2026-12-28, by an orchestrator reading its teammates: 7 of 14 checks printed nothing and
// ended as success. Two causes, one per half of this file:
//   - the verb spawned a terminal it did not hold. For an agent the idle sweep had ended, that
//     spawn is a start: four checks started four agents again, one a second. What such an agent
//     said last is on disk, and that is what a check of it answers.
//   - a terminal attached a moment ago has an empty screen until its client's first frame is
//     parsed, and the verb read it at once.

import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const painters: Array<(data: string) => void> = []
const exits: Array<(exit: { exitCode: number }) => void> = []

vi.mock('node-pty', () => ({
  default: {
    spawn: () => ({
      write: () => undefined,
      resize: () => undefined,
      kill: () => undefined,
      onData: (cb: (data: string) => void) => {
        painters.push(cb)
      },
      onExit: (cb: (exit: { exitCode: number }) => void) => {
        exits.push(cb)
      }
    })
  }
}))

import { PtySession, setBackends, setMultiplexer } from '../src/main/pty'
import type { Multiplexer } from '../src/main/multiplexer'
import { cmdCheck, screenToCheck } from '../src/main/socket-server'
import type { SocketServerDeps } from '../src/main/socket-server'
import { WorkspaceStore } from '../src/main/store'
import type { CliRequest, TerminalNodeData } from '../src/shared/model'

const fakeMux = {
  id: 'fake',
  capabilities: { persistsAcrossRestart: false, copyModeSearch: false, wheelScrollback: false, agentLifecycle: false },
  available: () => true,
  sessionExists: () => false,
  ensureSession: () => undefined,
  attachSpawn: () => ({ file: '/bin/true', args: [], env: {} }),
  killSession: () => undefined,
  listSessions: () => [],
  scrollState: () => ({ scrollRow: null, historySize: null }),
  jumpToText: () => undefined,
  exitCopyMode: () => undefined,
  panePid: () => null,
  paneLaunch: () => null,
  reloadConfig: () => undefined
} as unknown as Multiplexer

/** A terminal's mirror as the daemon makes one: attached, with nothing shown yet. */
function attach(terminalId = 'term-s', mux: Multiplexer = fakeMux): PtySession {
  setMultiplexer(mux)
  setBackends([])
  return new PtySession({ terminalId, command: 'claude', cwd: '/tmp', socketPath: '/tmp/cookrew-test.sock', cliDir: '/tmp', cols: 80, rows: 24 })
}

/** The attach client of the newest mirror writes data. */
function paint(data: string): void {
  const painter = painters.at(-1)
  if (!painter) throw new Error('no attach client was spawned')
  painter(data)
}

const CLEAR = '\u001b[2J\u001b[H'
const soon = (ms: number, fn: () => void): void => void setTimeout(fn, ms)

describe('a mirror has shown nothing until its client paints words (PtySession.hasShown)', () => {
  it('is false from the attach until words are parsed, and the screen is empty meanwhile', async () => {
    const session = attach()
    expect(session.hasShown()).toBe(false)
    expect(session.viewportText()).toBe('')
    paint(CLEAR) // the client clears before it paints: still no words
    await session.settledViewport()
    expect(session.hasShown()).toBe(false)
    expect(session.viewportText()).toBe('')
    paint('The second try took\r\n')
    expect(await session.settledViewport()).toBe('The second try took')
    expect(session.hasShown()).toBe(true)
    session.dispose()
  })

  it('stays true when the pane is wiped afterwards: that is a blank pane, not an unread one', async () => {
    const session = attach()
    paint('make test\r\n')
    await session.settledViewport()
    paint(CLEAR)
    expect(await session.settledViewport()).toBe('')
    expect(session.hasShown()).toBe(true)
    session.dispose()
  })

  it('has shown nothing again once its client dropped and another attached: the screen was cleared for it', async () => {
    const session = attach('term-r', { ...fakeMux, id: 'herdr' } as unknown as Multiplexer)
    paint('make test\r\n')
    await session.settledViewport()
    expect(session.hasShown()).toBe(true)
    const clients = painters.length
    paint('herdr: lost connection to server: Resource temporarily unavailable (os error 35)\r\n')
    exits.at(-1)?.({ exitCode: 1 })
    await vi.waitFor(() => expect(painters.length).toBe(clients + 1), { timeout: 3000 })
    expect(await session.settledViewport()).toBe('')
    expect(session.hasShown()).toBe(false)
    paint('back\r\n')
    expect(await session.settledViewport()).toBe('back')
    expect(session.hasShown()).toBe(true)
    session.dispose()
  })
})

/** A mirror as the check reads it: its words, and whether it has held any since its attach. */
class Mirror extends EventEmitter {
  private words = ''
  private held = false
  viewportText(): string {
    return this.words
  }
  hasShown(): boolean {
    return this.held
  }
  /** A frame of the attach client, parsed. */
  paint(words: string): void {
    this.words = words
    this.held = this.held || words !== ''
    this.emit('parsed')
  }
}

describe('the screen a check answers (screenToCheck)', () => {
  it('answers a terminal that has a screen at once', async () => {
    const mirror = new Mirror()
    mirror.paint('Done: 3 files changed')
    const started = Date.now()
    await expect(screenToCheck(mirror, 'Coder', 60_000)).resolves.toBe('Done: 3 files changed')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(mirror.listenerCount('parsed')).toBe(0)
  })

  it('waits for the first frame of a terminal attached a moment ago', async () => {
    const mirror = new Mirror()
    soon(20, () => mirror.paint('The second try took'))
    await expect(screenToCheck(mirror, 'Coder', 5000)).resolves.toBe('The second try took')
    expect(mirror.listenerCount('parsed')).toBe(0)
  })

  it('does not take a frame that paints no words for the screen', async () => {
    const mirror = new Mirror()
    soon(10, () => mirror.paint('')) // the client's own clear, before it paints
    soon(40, () => mirror.paint('ready'))
    await expect(screenToCheck(mirror, 'Coder', 5000)).resolves.toBe('ready')
  })

  it('says so when no screen comes, and does not answer nothing as success', async () => {
    const mirror = new Mirror()
    await expect(screenToCheck(mirror, 'Coder', 30)).rejects.toThrow("Agent 'Coder': its terminal has shown nothing since it was attached")
    expect(mirror.listenerCount('parsed')).toBe(0)
  })

  it('answers a pane wiped after it had words as blank, at once', async () => {
    const mirror = new Mirror()
    mirror.paint('make test')
    mirror.paint('') // clear
    const started = Date.now()
    await expect(screenToCheck(mirror, 'Coder', 60_000)).resolves.toBe('')
    expect(Date.now() - started).toBeLessThan(1000)
  })
})

const LEAD = 'a1b2c3d4-0000-4000-8000-000000000001'
const WALKER = 'e5f6a7b8-0000-4000-8000-000000000002'

const terminal = (id: string, name: string): TerminalNodeData => ({
  kind: 'terminal', id, name, preset: 'Claude Code', command: 'claude', cwd: '/tmp',
  orch: false, role: null, position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
})
const check = (name: string): CliRequest => ({ id: 'r1', cmd: 'check', args: [name], flags: {}, terminalId: LEAD })

/**
 * A lead wired to Walker, whose terminal the daemon does not hold. `running` is what the registry
 * says of Walker's process, `replies` what its conversation keeps; `spawned` is every terminal the
 * verb made the daemon spawn.
 */
function crew(running: boolean, replies: string[] = []) {
  const store = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-check-screen-')), 'data'))
  store.addNode(terminal(LEAD, 'Lead'))
  store.addNode(terminal(WALKER, 'Walker'))
  store.connect(LEAD, WALKER)
  const held = new Map<string, PtySession>()
  const spawned: string[] = []
  const deps = {
    store,
    listWorkspaces: () => store.list(),
    agents: { list: () => [], lookup: (id: string) => (id === WALKER ? { active: running, failure: null } : undefined) },
    isServed: () => false,
    turns: { history: (id: string) => (id === WALKER ? replies.map((reply, index) => ({ index, prompt: 'go on', reply, startedAt: 1, endedAt: 2 })) : []) },
    ptys: { get: (id: string) => held.get(id) },
    spawnTerminal: (node: TerminalNodeData) => {
      spawned.push(node.id)
      held.set(node.id, attach(node.id))
    }
  } as unknown as SocketServerDeps
  return { deps, held, spawned }
}

describe('cookrew check, the verb (cmdCheck)', () => {
  const ASLEEP = "Agent 'Walker': asleep (its card is on the canvas; the next ask wakes it); it has no screen to read, and a check starts nothing."

  it('starts no agent that is asleep: it answers what the agent said last, from its conversation', async () => {
    const { deps, spawned } = crew(false, ['The first try failed.', 'The second try took.\n'])
    await expect(cmdCheck(check('Walker'), deps)).resolves.toBe(
      `${ASLEEP} Its last reply, as its conversation keeps it:\n\nThe second try took.`
    )
    expect(spawned).toEqual([])
  })

  it('says only that when an agent asleep has said nothing yet, and still spawns nothing', async () => {
    const { deps, spawned } = crew(false)
    await expect(cmdCheck(check('Walker'), deps)).rejects.toThrow(ASLEEP)
    expect(spawned).toEqual([])
  })

  it('answers the screen of a running agent whose terminal it attached itself, not the emptiness before it', async () => {
    const { deps, held, spawned } = crew(true)
    soon(20, () => paint('The second try took\r\n'))
    await expect(cmdCheck(check('Walker'), deps)).resolves.toBe('The second try took')
    expect(spawned).toEqual([WALKER])
    held.get(WALKER)?.dispose()
  })

  it('answers a terminal the daemon holds at once, whatever the registry says, and attaches nothing', async () => {
    const { deps, held, spawned } = crew(false)
    const session = attach(WALKER)
    held.set(WALKER, session)
    paint('Done: 3 files changed\r\n')
    await session.settledViewport()
    await expect(cmdCheck(check('Walker'), deps)).resolves.toBe('Done: 3 files changed')
    expect(spawned).toEqual([])
    session.dispose()
  })
})
