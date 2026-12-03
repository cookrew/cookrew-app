import { afterEach, describe, expect, it } from 'vitest'
import { DirectMultiplexer } from '../src/main/direct-multiplexer'
import type { AttachSpec } from '../src/main/multiplexer'
import {
  UTF8_CONSOLE,
  findPwsh,
  forgetWindowsPaneLaunch,
  parsePolicyProbe,
  powerShellQuote,
  probePolicy,
  relaxesPolicy,
  runsAsDaemon,
  setWindowsPanes,
  windowsEnv,
  windowsPaneArgs,
  windowsPanesOn,
  windowsPowerShell
} from '../src/main/windows-panes'

/**
 * A PANE ON WINDOWS UNDER THE MYGO APP (W3, native/WINDOWS-W3.md): the direct
 * backend runs `$SHELL -l -c`, and Windows has no SHELL and no /bin/zsh, so the
 * MyGo daemon's panes run PowerShell in ConPTY. Electron's Windows build never
 * turns this on (it is not the daemon) and keeps its spawn. The runner's own
 * test, with a real ConPTY, is windows-panes.win32.test.ts.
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

afterEach(() => {
  setWindowsPanes(false)
  forgetWindowsPaneLaunch()
})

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

  it('is PowerShell 7 where it is installed: on PATH first, else where its installer puts it', () => {
    const at = (...files: string[]) => (file: string) => files.includes(file)
    const env = { Path: 'C:\\Windows\\System32;"C:\\Tools\\pwsh";', ProgramFiles: 'C:\\Program Files' }
    expect(findPwsh(env, at('C:\\Tools\\pwsh\\pwsh.exe', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'))).toBe('C:\\Tools\\pwsh\\pwsh.exe')
    expect(findPwsh(env, at('C:\\Program Files\\PowerShell\\7\\pwsh.exe'))).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
    expect(findPwsh({ PATH: 'C:\\x' }, at())).toBeNull()
  })

  it('sets its console to UTF-8, then is the shell itself without a command', () => {
    expect(windowsPaneArgs(null)).toEqual(['-NoLogo', '-NoExit', '-Command', UTF8_CONSOLE])
    expect(windowsPaneArgs('  ')).toEqual(['-NoLogo', '-NoExit', '-Command', UTF8_CONSOLE])
    expect(UTF8_CONSOLE).toContain('[Console]::OutputEncoding')
    expect(UTF8_CONSOLE).toContain('[Console]::InputEncoding')
  })

  it('runs a command with its arguments and exits with its code', () => {
    expect(windowsPaneArgs('claude')).toEqual(['-NoLogo', '-Command', `${UTF8_CONSOLE}; claude; exit $LASTEXITCODE`])
    expect(windowsPaneArgs('codex', ['--model', 'gpt 5', "it's", '1GB', '0x10', '42', 'C:\\a b\\c.txt'])).toEqual([
      '-NoLogo',
      '-Command',
      `${UTF8_CONSOLE}; codex '--model' 'gpt 5' 'it''s' '1GB' '0x10' 42 'C:\\a b\\c.txt'; exit $LASTEXITCODE`
    ])
  })

  it('takes RemoteSigned for its process when told, before the command', () => {
    expect(windowsPaneArgs(null, [], { relax: true }).slice(0, 3)).toEqual(['-NoLogo', '-ExecutionPolicy', 'RemoteSigned'])
    expect(windowsPaneArgs('codex', [], { relax: true }).slice(0, 4)).toEqual(['-NoLogo', '-ExecutionPolicy', 'RemoteSigned', '-Command'])
  })
})

describe('the execution policy', () => {
  const probe = (effective: string, scopes: Record<string, string> = {}) =>
    parsePolicyProbe(
      [
        ...Object.entries({ MachinePolicy: 'Undefined', UserPolicy: 'Undefined', Process: 'Undefined', CurrentUser: 'Undefined', LocalMachine: 'Undefined', ...scopes }).map(
          ([scope, policy]) => `${scope}=${policy}`
        ),
        `Effective=${effective}`
      ].join('\r\n')
    )

  it('reads every scope and the one in effect', () => {
    expect(probe('Restricted', { LocalMachine: 'Restricted' })).toEqual({
      effective: 'Restricted',
      scopes: { MachinePolicy: 'Undefined', UserPolicy: 'Undefined', Process: 'Undefined', CurrentUser: 'Undefined', LocalMachine: 'Restricted' }
    })
    expect(parsePolicyProbe('garbage')).toBeNull()
  })

  it('is relaxed where it is Restricted, the client’s default, and nothing else set it', () => {
    expect(relaxesPolicy(probe('Restricted'))).toBe(true)
    expect(relaxesPolicy(probe('Restricted', { CurrentUser: 'Restricted' }))).toBe(true)
  })

  it('is left as the user, an administrator or a group policy set it', () => {
    expect(relaxesPolicy(probe('AllSigned', { CurrentUser: 'AllSigned' }))).toBe(false)
    expect(relaxesPolicy(probe('RemoteSigned', { LocalMachine: 'RemoteSigned' }))).toBe(false)
    expect(relaxesPolicy(probe('Bypass', { CurrentUser: 'Bypass' }))).toBe(false)
    // A group policy overrides the process's, and would say so in the pane.
    expect(relaxesPolicy(probe('Restricted', { MachinePolicy: 'Restricted' }))).toBe(false)
    expect(relaxesPolicy(probe('Restricted', { UserPolicy: 'Restricted' }))).toBe(false)
    expect(relaxesPolicy(null)).toBe(false)
  })

  it('asks the shell without its profile, and takes no answer as not known', () => {
    const seen: string[][] = []
    const answered = probePolicy('pwsh.exe', (file, args) => {
      seen.push([file, ...args])
      return 'MachinePolicy=Undefined\r\nUserPolicy=Undefined\r\nEffective=Restricted\r\n'
    })
    expect(answered?.effective).toBe('Restricted')
    expect(seen[0].slice(0, 4)).toEqual(['pwsh.exe', '-NoLogo', '-NoProfile', '-NonInteractive'])
    expect(
      probePolicy('pwsh.exe', () => {
        throw new Error('ENOENT')
      })
    ).toBeNull()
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
    const spawn = new DirectMultiplexer().attachSpawn({ ...SPEC, args: ['--resume', 'a b'], env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425' } })
    expect(spawn.file).toBe(POWERSHELL)
    expect(spawn.env).toEqual({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425' })
    expect(spawn.args.at(-1)).toBe(`${UTF8_CONSOLE}; claude --permission-mode bypassPermissions '--resume' 'a b'; exit $LASTEXITCODE`)
  })

  it('opens the shell itself for a pane with no command', () => {
    setWindowsPanes(true)
    const spawn = new DirectMultiplexer().attachSpawn({ ...SPEC, command: '' })
    expect(spawn).toEqual({ file: POWERSHELL, args: [...spawn.args.slice(0, -3), '-NoExit', '-Command', UTF8_CONSOLE] })
  })

  it('is the login shell as before when it is off (the Mac, Electron’s Windows build)', () => {
    expect(new DirectMultiplexer().attachSpawn({ ...SPEC, shell: '/bin/zsh' })).toEqual({
      file: '/bin/zsh',
      args: ['-l', '-c', 'claude --permission-mode bypassPermissions']
    })
  })
})
