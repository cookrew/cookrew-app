import { describe, expect, it } from 'vitest'
import { harnessLaunchLine } from '../src/main/harness-launch'
import { stripBoardPrompt } from '../src/main/todo-board'

const role = {
  systemFile: '/Users/me/.cookrew/role-sessions/t-1/launch/system.md',
  pluginDir: '/Users/me/.cookrew/role-sessions/t-1/launch',
  pointer: 'Your role "QA" for this session is in /Users/me/.cookrew/role-sessions/t-1/launch/ROLE.md: read it before your first task and follow it.'
}
const card = { cwd: '/w', terminalId: 't-1' }

describe('a recruited role on the launch line', () => {
  it('Claude: only the prompt FILE and the plugin folder ride the line, never the role text', () => {
    const line = harnessLaunchLine('claude --permission-mode auto', { ...card, role, boardPrompt: 'BOARD TEXT' })
    expect(line).toBe(
      `claude --append-system-prompt-file '${role.systemFile}' --plugin-dir '${role.pluginDir}' --permission-mode auto`
    )
    // The board's prompt is in system.md (role-service.ts), not on the line.
    expect(line).not.toContain('BOARD TEXT')
    expect(line).not.toContain('--append-system-prompt ')
  })

  it('Codex: developer_instructions carries a one-line pointer, not the role', () => {
    const line = harnessLaunchLine('codex', { ...card, role })
    expect(line).toContain('developer_instructions=')
    expect(line).toContain('ROLE.md')
    expect(line.split('\n')).toHaveLength(1)
  })

  it('a copy of the card is made without any of it', () => {
    const line = harnessLaunchLine('claude --permission-mode auto', { ...card, role })
    expect(stripBoardPrompt(line)).toBe('claude --permission-mode auto')
    const codex = harnessLaunchLine('codex', { ...card, role, boardPrompt: 'b' })
    expect(stripBoardPrompt(codex)).not.toContain('developer_instructions')
  })

  it('a --plugin-dir the user chose themselves is kept', () => {
    expect(stripBoardPrompt("claude --plugin-dir '/Users/me/my-plugin'")).toBe("claude --plugin-dir '/Users/me/my-plugin'")
  })

  it('without a role the board line is as before', () => {
    expect(harnessLaunchLine('claude', { ...card, boardPrompt: 'B' })).toBe("claude --append-system-prompt B")
    expect(harnessLaunchLine('claude', card)).toBe('claude')
  })
})
