// `cookrew status`, with ANOTHER workspace on screen.
//
// Seen 2026-12-27: the listing named two working agents by the first letters of their card
// ids. A row's name was looked up on the canvas the window shows, and the person was looking
// at another workspace. Nobody reads an id, and a script that finds a row by its card's name
// finds none.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cmdStatus } from '../src/main/socket-server'
import type { SocketServerDeps } from '../src/main/socket-server'
import { WorkspaceStore } from '../src/main/store'
import type { CliRequest, TerminalNodeData } from '../src/shared/model'

const LEAD = 'a1b2c3d4-0000-4000-8000-000000000001'
const WALKER = 'e5f6a7b8-0000-4000-8000-000000000002'
const GONE = 'c9d0e1f2-0000-4000-8000-000000000003'

const terminal = (id: string, name: string): TerminalNodeData => ({
  kind: 'terminal', id, name, preset: 'Claude Code', command: 'claude', cwd: '/tmp',
  orch: false, role: null, position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
})
const request = (args: string[]): CliRequest => ({ id: 'r1', cmd: 'status', args, flags: {}, terminalId: LEAD })
const tracked = (terminalId: string, phase: string, turnCount: number) => ({ terminalId, phase, turnCount, turnStartedAt: null })

/** Two wired agents live in "GOAT"; the window shows "GOAT" or "Cookrew". */
function setup(onScreen: 'its own workspace' | 'another workspace') {
  const store = new WorkspaceStore(
    path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-status-any-')), 'data'),
    { multiInstance: true }
  )
  store.renameWorkspace(store.focusedId, 'GOAT')
  store.addNode(terminal(LEAD, 'Lead'))
  store.addNode(terminal(WALKER, 'Walker'))
  store.connect(LEAD, WALKER)
  const cookrew = store.createWorkspace('Cookrew', '/tmp').id
  if (onScreen === 'another workspace') store.switchWorkspace(cookrew)
  const deps = {
    store,
    agents: { list: () => [], lookup: () => undefined },
    turns: {
      listVerified: () => [tracked(LEAD, 'thinking', 4), tracked(WALKER, 'replied', 3), tracked(GONE, 'idle', 1)]
    }
  } as unknown as SocketServerDeps
  return { deps }
}

describe.each(['its own workspace', 'another workspace'] as const)('cookrew status — the window shows %s', (onScreen) => {
  it('lists every tracked card by its name', () => {
    const { deps } = setup(onScreen)
    const rows = cmdStatus(request([]), deps).split('\n')
    expect(rows[0]).toBe('Lead: thinking — working · 4 turns')
    expect(rows[1]).toBe('Walker: replied — turn ENDED, unread — a continuation needs a fresh dispatch · 3 turns')
  })

  it('answers for one named card by its name', () => {
    const { deps } = setup(onScreen)
    expect(cmdStatus(request(['Walker']), deps)).toBe(
      'Walker: replied — turn ENDED, unread — a continuation needs a fresh dispatch · 3 turns'
    )
  })

  it('keeps the first letters of the id for a card no canvas holds', () => {
    const { deps } = setup(onScreen)
    expect(cmdStatus(request([]), deps).split('\n')[2]).toBe('c9d0e1f2: idle — idle · 1 turns')
  })
})
