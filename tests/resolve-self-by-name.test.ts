import { describe, expect, it } from 'vitest'
import { resolveSelfByName } from '../src/main/socket-server'
import type { TerminalNodeData } from '../src/shared/model'

/**
 * Identity for a caller that is NOT a pane.
 *
 * `cookrew` on the system PATH has no COOKREW_TERMINAL_ID, so `--as "Name"`
 * says who to speak as. Names are what the user knows — the canvas and
 * `cookrew list` show names, never terminal ids.
 */

const term = (id: string, name: string): TerminalNodeData =>
  ({
    kind: 'terminal',
    id,
    name,
    preset: 'Claude Code',
    command: 'claude',
    cwd: '/w',
    orch: false
  }) as TerminalNodeData

const store = (terminals: TerminalNodeData[]): never =>
  ({
    terminals: () => terminals,
    terminalsAcross: () => terminals
  }) as never

describe('resolveSelfByName', () => {
  it('resolves a unique name', () => {
    const found = resolveSelfByName('Tinker', store([term('a', 'Velvet'), term('b', 'Tinker')]))
    expect(found.id).toBe('b')
  })

  it('is case- and whitespace-insensitive, because humans type it', () => {
    expect(resolveSelfByName('  tinker ', store([term('b', 'Tinker')])).id).toBe('b')
  })

  it('THROWS on an ambiguous name instead of picking one', () => {
    // The load-bearing assertion. Two agents can share a name across
    // workspaces, and silently choosing one would send a prompt to the wrong
    // agent — a mistake the user would attribute to the agent, not the CLI.
    expect(() =>
      resolveSelfByName('Conductor', store([term('a', 'Conductor'), term('b', 'Conductor')]))
    ).toThrow(/More than one terminal is named/)
  })

  it('points at a discovery command when the name is unknown', () => {
    expect(() => resolveSelfByName('Nobody', store([term('a', 'Velvet')]))).toThrow(
      /cookrew list --all/
    )
  })

  it('takes the card id, whole or by a unique 8+ character prefix', () => {
    const cards = store([term('6b665ef5-3401-4d34-8579-3fe17996aad4', 'A'), term('6b665ef6-0000-4000-8000-000000000000', 'B')])
    expect(resolveSelfByName('6b665ef5-3401-4d34-8579-3fe17996aad4', cards).name).toBe('A')
    expect(resolveSelfByName('6B665EF5', cards).name).toBe('A')
    // Shared prefix: ambiguous, so not an identity.
    expect(() => resolveSelfByName('6b665ef', cards)).toThrow(/No terminal named/)
    expect(() => resolveSelfByName('6b665e', cards)).toThrow(/--as <id>/)
  })

  it('a name still wins over an id that happens to read the same', () => {
    expect(resolveSelfByName('deadbeef', store([term('deadbeef-1', 'X'), term('z', 'deadbeef')])).id).toBe('z')
  })

  it('takes the name as the card draws it, harness beside it (2026-12-19)', () => {
    const alma = { ...term('6b66', '远程桌面对标'), preset: 'Alma' } as TerminalNodeData
    expect(resolveSelfByName('远程桌面对标 Alma', store([alma, term('x', 'Other')])).id).toBe('6b66')
    expect(resolveSelfByName('远程桌面对标 · alma', store([alma])).id).toBe('6b66')
    expect(() => resolveSelfByName('远程桌面对标 Codex', store([alma]))).toThrow(/No terminal named/)
  })

  it('falls back to the durable registry by id too', () => {
    const agents = { list: () => [{ id: 'r1', name: 'Beacon', preset: 'Claude Code', command: 'claude', cwd: '/w', orch: false, workspaceId: 'w', workspaceName: 'W', active: false }] } as never
    expect(resolveSelfByName('r1', store([]), agents).name).toBe('Beacon')
  })

  it('falls back to the durable registry, which outlives workspace files', () => {
    // Same reboot-safety resolveSelf has: after a cold start the registry may
    // know an agent that no workspace file does yet.
    const agents = {
      list: () => [
        {
          id: 'r1',
          name: 'Beacon',
          preset: 'Claude Code',
          command: 'claude',
          cwd: '/w',
          orch: false,
          workspaceId: 'w',
          workspaceName: 'W',
          active: true
        }
      ]
    } as never
    expect(resolveSelfByName('Beacon', store([]), agents).id).toBe('r1')
  })
})

describe('rosterState', () => {
  it('says asleep, not inactive, for a card the idle sweep stopped (云沙箱无法点击, 2026-12-19)', async () => {
    const { rosterState } = await import('../src/main/socket-server')
    expect(rosterState({ active: true, failure: null }, true)).toBe('active')
    expect(rosterState({ active: false, failure: null }, true)).toMatch(/^asleep/)
    expect(rosterState({ active: false, failure: null }, false)).toBe('inactive (no card)')
    expect(rosterState({ active: false, failure: { kind: 'x' } as never }, true)).toBe('failed to start')
  })
})
