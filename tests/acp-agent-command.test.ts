// How the ACP host starts an agent's command (cli/host/agent-command.mjs): the
// word as named everywhere but Windows, where npm installs an agent as a .cmd
// shim that only cmd.exe runs. Windows is stubbed here (platform, env, files),
// so every runner checks the rules; the Windows CI leg runs them for real.

import { describe, expect, it } from 'vitest'
import { agentCommand, cmdArgument, windowsWhich } from '../cli/host/agent-command.mjs'

const NPM = 'C:\\Users\\me\\AppData\\Roaming\\npm'
const SYSTEM = 'C:\\Windows\\System32'
const env = { Path: `${SYSTEM};${NPM}`, PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: `${SYSTEM}\\cmd.exe` }
const on = (...files: string[]) => (file: string): boolean => files.includes(file)

describe('an agent command off Windows', () => {
  it('is the word as named, with its arguments untouched', () => {
    expect(agentCommand('dsh', ['--patch', '/a b/c.yml'], { platform: 'darwin', env, exists: on() })).toEqual({
      file: 'dsh',
      args: ['--patch', '/a b/c.yml'],
      options: {}
    })
  })
})

describe('an agent command on Windows', () => {
  it('is found on PATH by PATHEXT, never as npm\u2019s extension-less sh script', () => {
    expect(windowsWhich('dsh', env, on(`${NPM}\\dsh`, `${NPM}\\dsh.cmd`))).toBe(`${NPM}\\dsh.cmd`)
    expect(windowsWhich('dsh', env, on(`${NPM}\\dsh`))).toBeNull()
    // PATH is read under any spelling, the first in sort order winning, as a Windows child reads its env.
    expect(windowsWhich('dsh', { PATH: NPM, Path: SYSTEM }, on(`${NPM}\\dsh.exe`, `${SYSTEM}\\dsh.exe`))).toBe(`${NPM}\\dsh.exe`)
    expect(windowsWhich('C:\\tools\\node.exe', env, on('C:\\tools\\node.exe'))).toBe('C:\\tools\\node.exe')
  })

  it('runs a program straight, and a word it cannot find as named (so the host says how to install it)', () => {
    expect(agentCommand('dsh', ['--profile', 'acp'], { platform: 'win32', env, exists: on(`${NPM}\\dsh.exe`) })).toEqual({
      file: `${NPM}\\dsh.exe`,
      args: ['--profile', 'acp'],
      options: {}
    })
    expect(agentCommand('dsh', ['--profile', 'acp'], { platform: 'win32', env, exists: on() })).toEqual({
      file: 'dsh',
      args: ['--profile', 'acp'],
      options: {}
    })
  })

  it('hands a .cmd to cmd.exe, each argument quoted for it and then for the program', () => {
    const started = agentCommand('dsh', ['--profile', 'acp', '--patch', 'C:\\Users\\Mira Chen\\card-9.yml'], {
      platform: 'win32',
      env,
      exists: on(`${NPM}\\dsh.cmd`)
    })
    expect(started.file).toBe(`${SYSTEM}\\cmd.exe`)
    expect(started.options).toEqual({ windowsVerbatimArguments: true })
    expect(started.args).toEqual([
      '/d',
      '/s',
      '/c',
      `"${NPM}\\dsh.cmd --profile acp --patch ^"C:\\Users\\Mira^ Chen\\card-9.yml^""`
    ])
  })

  it('refuses to hand cmd.exe an argument that could end its quoting (an npm shim reads its arguments twice)', () => {
    for (const bad of ['x"&echo owned>owned&"y', 'a\nb', 'a\rb', 'a\0b']) {
      expect(() => agentCommand('dsh', ['--patch', bad], { platform: 'win32', env, exists: on(`${NPM}\\dsh.cmd`) })).toThrow(/cannot be passed/)
    }
    // A program started straight takes it: no cmd.exe reads it.
    expect(agentCommand('dsh', ['say "hi"'], { platform: 'win32', env, exists: on(`${NPM}\\dsh.exe`) }).args).toEqual(['say "hi"'])
  })

  it('starts the system\u2019s own cmd.exe when COMSPEC is unset, never one found in the workspace', () => {
    const bare = { Path: NPM, SystemRoot: 'C:\\Windows' }
    expect(agentCommand('dsh', [], { platform: 'win32', env: bare, exists: on(`${NPM}\\dsh.cmd`) }).file).toBe('C:\\Windows\\System32\\cmd.exe')
  })

  it('quotes what cmd.exe would read as its own', () => {
    expect(cmdArgument('plain-word_1.2:/x\\y~z')).toBe('plain-word_1.2:/x\\y~z')
    expect(cmdArgument('')).toBe('^"^"')
    expect(cmdArgument('a&b|c>d')).toBe('^"a^&b^|c^>d^"')
    expect(cmdArgument('%PATH%')).toBe('^"^%PATH^%^"')
    expect(cmdArgument('say "hi"')).toBe('^"say^ \\^"hi\\^"^"')
    expect(cmdArgument('C:\\dir with space\\')).toBe('^"C:\\dir^ with^ space\\\\^"')
    // A node_modules\.bin shim reads its arguments through cmd.exe once more.
    expect(cmdArgument('a&b', true)).toBe('^^^"a^^^&b^^^"')
  })
})
