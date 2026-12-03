import { afterEach, describe, expect, it } from 'vitest'
import { DirectMultiplexer } from '../src/main/direct-multiplexer'
import type { AttachSpec } from '../src/main/multiplexer'
import { powerShellQuote, runsAsDaemon, setWindowsPanes, windowsEnv, windowsPaneArgs, windowsPanesOn, windowsPowerShell } from '../src/main/windows-panes'

/**
 * A PANE ON WINDOWS UNDER THE MYGO APP (W3, native/WINDOWS-W3.md): the direct
 * backend runs `$SHELL -l -c`, and Windows has no SHELL and no /bin/zsh, so the
 * MyGo daemon's panes run Windows PowerShell in ConPTY. Electron's Windows
 * build never turns this on (it is not the daemon) and keeps its spawn.
 */

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

const SPEC: AttachSpec = {
  sessionName: 'cookrew_abc',
  command: 'claude --permission-mode bypassPermissions',
  shell: POWERSHELL,
  terminalId: 'abc-123',
  socketPath: '\\\\.\\pipe\\cookrew',
  cliDir: 'C:\\cookrew\\cli',
  path: 'C:\\cookrew\\cli;C:\\Windows\\System32',
  cwd: 'C:\\work'
}

afterEach(() => setWindowsPanes(false))

describe('whether panes run as on Windows', () => {
  it('is the daemon’s word alone: an object without it, Electron’s app, is not the daemon', () => {
    expect(runsAsDaemon({})).toBe(false)
    expect(runsAsDaemon(null)).toBe(false)
    expect(runsAsDaemon({ runsAsDaemon: 'yes' })).toBe(false)
    expect(runsAsDaemon({ runsAsDaemon: true })).toBe(true)
  })

  it('is off until index.ts turns it on', () => {
    expect(windowsPanesOn()).toBe(false)
    setWindowsPanes(true)
    expect(windowsPanesOn()).toBe(true)
  })
})

describe('the shell', () => {
  it('is Windows PowerShell under the system root, whatever PATH holds', () => {
    expect(windowsPowerShell({ SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(windowsPowerShell({})).toBe(POWERSHELL)
  })

  it('is the shell itself without a command, else runs it with -Command', () => {
    expect(windowsPaneArgs(null)).toEqual(['-NoLogo'])
    expect(windowsPaneArgs('  ')).toEqual(['-NoLogo'])
    expect(windowsPaneArgs('claude')).toEqual(['-NoLogo', '-Command', 'claude'])
    expect(windowsPaneArgs('codex', ['--model', 'gpt 5', "it's", '1GB', '0x10', '42', 'C:\\a b\\c.txt'])).toEqual([
      '-NoLogo',
      '-Command',
      "codex '--model' 'gpt 5' 'it''s' '1GB' '0x10' 42 'C:\\a b\\c.txt'"
    ])
  })
})

describe('an argument as PowerShell reads it', () => {
  it('stays bare when it is a plain word or digits', () => {
    for (const plain of ['claude', 'a.b/c_d', 'C:\\work\\x', 'x=1', 'v1.2+3', '42']) expect(powerShellQuote(plain)).toBe(plain)
  })

  it('is single-quoted otherwise, its quotes doubled, the typographic ones too', () => {
    expect(powerShellQuote('')).toBe("''")
    expect(powerShellQuote('a b')).toBe("'a b'")
    expect(powerShellQuote('$env:X')).toBe("'$env:X'")
    expect(powerShellQuote('a;b|c&d')).toBe("'a;b|c&d'")
    expect(powerShellQuote("it's")).toBe("'it''s'")
    expect(powerShellQuote('it’s ‘x’')).toBe("'it’’s ‘‘x’’'")
    expect(powerShellQuote('你好')).toBe("'你好'")
    // A word PowerShell would compute, a parameter-looking word and splatting stay words.
    for (const word of ['1GB', '0x10', '1e3', '-x', '@args', 'a,b']) expect(powerShellQuote(word)).toBe(`'${word}'`)
  })
})

describe('the environment', () => {
  it('has one entry per name, Windows’ way: the later value, the first spelling', () => {
    expect(windowsEnv({ Path: 'C:\\Windows', PATH: 'C:\\cli;C:\\Windows', y: '1', Y: '2', gone: undefined })).toEqual({
      Path: 'C:\\cli;C:\\Windows',
      y: '2'
    })
  })
})

describe('the direct backend on Windows', () => {
  it('runs the command in PowerShell, the route’s env with it', () => {
    setWindowsPanes(true)
    expect(new DirectMultiplexer().attachSpawn({ ...SPEC, args: ['--resume', 'a b'], env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425' } })).toEqual({
      file: POWERSHELL,
      args: ['-NoLogo', '-Command', "claude --permission-mode bypassPermissions '--resume' 'a b'"],
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425' }
    })
  })

  it('opens the shell itself for a pane with no command', () => {
    setWindowsPanes(true)
    expect(new DirectMultiplexer().attachSpawn({ ...SPEC, command: '' })).toEqual({ file: POWERSHELL, args: ['-NoLogo'] })
  })

  it('is the login shell as before when it is off (the Mac, Electron’s Windows build)', () => {
    expect(new DirectMultiplexer().attachSpawn({ ...SPEC, shell: '/bin/zsh' })).toEqual({
      file: '/bin/zsh',
      args: ['-l', '-c', 'claude --permission-mode bypassPermissions']
    })
  })
})
