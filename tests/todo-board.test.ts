import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserNodeData, CanvasNode } from '../src/shared/model'
import { harnessLaunchLine } from '../src/main/harness-launch'
import { harnessFor } from '../src/main/harness'
import {
  BOARD_CARD_NAME,
  boardApi,
  boardBase,
  boardName,
  boardPrompt,
  boardUrl,
  ensureBoardCard,
  repointBoardCards,
  stripBoardPrompt,
  withBoardPrompt
} from '../src/main/todo-board'

const PROMPT = boardPrompt({ url: 'https://note.cookrew.dev/d/cookrew-dev', card: 'TODO', name: 'Atlas', role: "Feature owner's lead" })

/** The words a POSIX shell makes of a launch line, after its first (the program). */
function argvOf(line: string): string[] {
  const out = execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${line.replace(/^\s*\S+/, '')}`])
  return out.toString('utf8').split('\0').slice(0, -1)
}

describe('the board is off until an address is set', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'cookrew-board-'))

  it('reads the env, then ~/.cookrew/todo-board.json, as an origin', () => {
    expect(boardBase({}, home)).toBeNull()
    writeFileSync(path.join(home, 'todo-board.json'), JSON.stringify({ url: 'http://127.0.0.1:5410/ignored?x=1' }))
    expect(boardBase({}, home)).toBe('http://127.0.0.1:5410')
    expect(boardBase({ COOKREW_TODO_BOARD: 'https://note.cookrew.dev' }, home)).toBeNull()
  })

  it('takes nothing but http(s)', () => {
    expect(boardBase({ COOKREW_TODO_BOARD: 'file:///etc/passwd' }, home)).toBeNull()
    expect(boardBase({ COOKREW_TODO_BOARD: 'javascript:alert(1)' }, home)).toBeNull()
    expect(boardBase({ COOKREW_TODO_BOARD: 'not a url' }, home)).toBeNull()
  })
})

describe('a workspace has one document', () => {
  it('named by its URL slug, or by its id when the slug will not do', () => {
    expect(boardUrl('https://note.cookrew.dev', 'cookrew-dev', 'w1')).toBe('https://note.cookrew.dev/d/cookrew-dev')
    expect(boardUrl('https://note.cookrew.dev', undefined, 'demo-WS_1')).toBe('https://note.cookrew.dev/d/w-demows1')
    expect(boardUrl('https://note.cookrew.dev', '../x', 'a')).toBe('https://note.cookrew.dev/d/w-a')
  })

  it('names an agent the way the board reads it: no colon, one line', () => {
    expect(boardName('版本经理: 0.7.8')).toBe('版本经理 0.7.8')
    expect(boardName('  ')).toBe('Agent')
  })
})

describe('the prompt', () => {
  it('names the agent, its role, the card and the board', () => {
    expect(PROMPT).toContain('You are "Atlas", in the role "Feature owner\'s lead"')
    expect(PROMPT).toContain('cookrew browser fill "TODO" "#new" "Atlas: <one line>"')
    expect(PROMPT).toContain('https://note.cookrew.dev/d/cookrew-dev')
    expect(PROMPT).toContain('https://note.cookrew.dev/d/cookrew-dev/agents.txt')
    expect(PROMPT).toContain('"#agent-rules"')
    for (const kind of ['coordinator', 'orchestrator', 'executor']) expect(PROMPT).toContain(`- ${kind}:`)
  })

  // A gateway that serves the model through its own Claude Code (Magpie's
  // Claude bridge) hands the card's tools over as mcp__tools__<Name>; a bare
  // "Bash" there answers "Bash is disabled for this session, in subagents as
  // well as here", and agents gave up whole turns on it (12-08, 12-19).
  it('tells the agent a refused tool name is a wrong name, never a disabled tool', () => {
    expect(PROMPT).toContain('mcp__tools__Bash')
    expect(PROMPT).toContain('"No such tool available"')
    expect(PROMPT).toContain('"is disabled for this session"')
    expect(PROMPT).toContain('exact name in your tool list')
  })
})

describe('the launch line', () => {
  it('gives Claude the prompt whole, right after its own word', () => {
    const line = withBoardPrompt('claude', 'claude --dangerously-skip-permissions --mcp-config a.json b.json', PROMPT)
    expect(line.startsWith('claude --append-system-prompt ')).toBe(true)
    if (process.platform !== 'win32') {
      expect(argvOf(line)).toEqual(['--append-system-prompt', PROMPT, '--dangerously-skip-permissions', '--mcp-config', 'a.json', 'b.json'])
    }
  })

  it('gives Codex the prompt as developer_instructions, a TOML string', () => {
    const line = withBoardPrompt('codex', 'codex -c tui.alternate_screen=never resume 0198', PROMPT)
    if (process.platform !== 'win32') {
      const args = argvOf(line)
      expect(args.slice(0, 1)).toEqual(['-c'])
      expect(args[1].startsWith('developer_instructions="')).toBe(true)
      expect(JSON.parse(args[1].slice('developer_instructions='.length))).toBe(PROMPT)
      expect(args.slice(2)).toEqual(['-c', 'tui.alternate_screen=never', 'resume', '0198'])
    }
  })

  it('is added once however often it is rebuilt, and stripped from a copy', () => {
    for (const [harness, bare] of [['claude', 'claude --model opus'], ['codex', 'codex -c tui.alternate_screen=never']] as const) {
      const once = withBoardPrompt(harness, bare, PROMPT)
      expect(withBoardPrompt(harness, once, PROMPT)).toBe(once)
      expect(stripBoardPrompt(once)).toBe(bare)
      expect(harnessFor(once)?.stripSessionFlags(once)).toBe(bare)
    }
  })

  it('reaches Claude and Codex through harnessLaunchLine, and no other harness', () => {
    const card = { cwd: '/tmp', terminalId: 't1', boardPrompt: PROMPT }
    expect(harnessLaunchLine('claude', card)).toContain('--append-system-prompt')
    expect(harnessLaunchLine('codex', card)).toMatch(/^codex -c 'developer_instructions=.*' -c tui\.alternate_screen=never$/s)
    expect(harnessLaunchLine('opencode', card)).toBe('opencode')
    expect(harnessLaunchLine('claude', { cwd: '/tmp', terminalId: 't1' })).toBe('claude')
  })
})

describe('the board card', () => {
  const URL_ = 'https://note.cookrew.dev/d/cookrew-dev'
  const card = (patch: Partial<BrowserNodeData>): BrowserNodeData => ({ kind: 'browser', id: 'b1', name: 'Board', url: 'https://example.com', position: { x: 0, y: 0 }, size: { width: 1, height: 1 }, ...patch })

  it('is made pinned, named TODO, on the workspace document, when there is none', () => {
    const made: CanvasNode[] = []
    const name = ensureBoardCard([], 'https://note.cookrew.dev/d/cookrew-dev', (n) => (made.push(n), n))
    expect(name).toBe(BOARD_CARD_NAME)
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ kind: 'browser', name: 'TODO', pinned: true, url: 'https://note.cookrew.dev/d/cookrew-dev' })
  })

  it('is found by its address, pinned or not, and never made twice', () => {
    const made: CanvasNode[] = []
    const add = (n: CanvasNode): CanvasNode => (made.push(n), n)
    expect(ensureBoardCard([card({ url: URL_, pinned: false })], URL_, add)).toBe('Board')
    expect(ensureBoardCard([card({ tabs: [{ id: 't', url: `${URL_}#L3`, title: '' }] })], URL_, add)).toBe('Board')
    expect(made).toEqual([])
  })

  it('is not another pinned page, nor a document whose name only starts the same', () => {
    const made: CanvasNode[] = []
    const add = (n: CanvasNode): CanvasNode => (made.push(n), n)
    ensureBoardCard([card({ pinned: true }), card({ id: 'b2', url: `${URL_}-old` })], URL_, add)
    expect(made).toHaveLength(1)
  })

  it('takes the name the workspace gave it when TODO was taken', () => {
    expect(ensureBoardCard([], 'u', (n) => ({ ...n, name: 'TODO 2' }))).toBe('TODO 2')
  })

  it('updates a restored board after the loopback port changes without duplicating or repinning it', () => {
    const old = 'http://127.0.0.1:5410/d/demo'
    const next = 'http://127.0.0.1:5411/d/demo'
    const add = vi.fn((node: BrowserNodeData) => node)
    const refresh = vi.fn()
    const tab = { id: 'tab', url: old, title: 'TODO' }
    expect(ensureBoardCard([card({ url: old, tabs: [tab], pinned: false })], next, add, refresh)).toBe('Board')
    expect(refresh).toHaveBeenCalledWith('b1', { url: next, tabs: [{ ...tab, url: next }] })
    expect(add).not.toHaveBeenCalled()
  })

  // 0.8.1: the board moved to a new port and only one card followed; "TODO (2)"
  // and "TODO (3)", opened by agents at /agents.txt, stayed on dead ports and
  // showed nothing, in Chrome and in the desktop's web view.
  it('moves every card on the document to the new port, keeping where on it each was', () => {
    const next = 'http://127.0.0.1:49588/d/demo'
    const patches: Record<string, Partial<BrowserNodeData>> = {}
    const names = repointBoardCards(
      [
        card({ id: 'a', name: 'TODO', url: 'http://127.0.0.1:60197/d/demo' }),
        card({ id: 'b', name: 'TODO (2)', url: 'http://127.0.0.1:51322/d/demo/agents.txt', tabs: [{ id: 't', url: 'http://127.0.0.1:51322/d/demo/agents.txt', title: '' }] }),
        card({ id: 'c', name: 'TODO (3)', url: 'http://127.0.0.1:63622/d/demo#L3' }),
        card({ id: 'd', name: 'on the new port', url: next }),
        card({ id: 'e', name: 'another document', url: 'http://127.0.0.1:60197/d/demo-old' }),
        card({ id: 'f', name: 'not the local board', url: 'https://note.cookrew.dev/d/demo' })
      ],
      next,
      (id, patch) => void (patches[id] = patch)
    )
    expect(names).toEqual(['TODO', 'TODO (2)', 'TODO (3)'])
    expect(patches.a).toEqual({ url: next })
    expect(patches.b).toEqual({ url: `${next}/agents.txt`, tabs: [{ id: 't', url: `${next}/agents.txt`, title: '' }] })
    expect(patches.c).toEqual({ url: `${next}#L3` })
    expect(Object.keys(patches)).toEqual(['a', 'b', 'c'])
  })
})

describe('the board API', () => {
  it('is the document address under /api, and nothing else', () => {
    expect(boardApi('https://note.cookrew.dev/d/cookrew-dev')).toBeNull()
    expect(boardApi('http://127.0.0.1:5410/d/w-1')).toBe('http://127.0.0.1:5410/api/d/w-1')
    expect(boardApi('https://note.cookrew.dev/d/../x')).toBeNull()
    expect(boardApi('not a url')).toBeNull()
  })
})
