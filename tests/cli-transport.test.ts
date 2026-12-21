import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLI_NOT_ON_WINDOWS, cliPipeName, cliTransport } from '../src/main/cli-transport'
import { cliCmdWrapper } from '../src/main/cli-shim'
import { startSocketServer } from '../src/main/socket-server'
import { testSocketPath } from './support/ipc-path'

/**
 * WHERE THE APP SERVES NO CLI (cli-transport.ts): today, Windows. The app
 * binds nothing there and says why; the CLI, finding no app, says the CLI is
 * not available on Windows rather than asking whether the app is running.
 * Nothing here claims the CLI works on Windows.
 */

const CLI = path.resolve('cli/cookrew.mjs')
const dirs: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cli-transport-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('cliTransport', () => {
  it('is a Unix-domain socket on macOS and Linux', () => {
    expect(cliTransport('darwin')).toEqual({ kind: 'unix-socket' })
    expect(cliTransport('linux')).toEqual({ kind: 'unix-socket' })
  })

  it('is nothing on Windows under Electron, and says so', () => {
    expect(cliTransport('win32')).toEqual({ kind: 'none', reason: CLI_NOT_ON_WINDOWS })
    expect(cliTransport('win32', false)).toEqual({ kind: 'none', reason: CLI_NOT_ON_WINDOWS })
    expect(CLI_NOT_ON_WINDOWS).toMatch(/not available on Windows/)
  })

  it('is a named pipe on Windows under the native app, and a socket elsewhere still', () => {
    expect(cliTransport('win32', true)).toEqual({ kind: 'named-pipe' })
    expect(cliTransport('darwin', true)).toEqual({ kind: 'unix-socket' })
  })
})

describe('the named pipe (Windows under the native app)', () => {
  it('is named for the runtime dir, as Windows compares paths, and the CLI names it alike', () => {
    const name = cliPipeName('C:/Users/Ana/AppData/Local/Temp/cookrew-runtime')
    expect(name).toMatch(/^\\\\\.\\pipe\\cookrew-cli-[0-9a-f]{16}$/)
    expect(cliPipeName('c:/users/ana/appdata/local/temp/COOKREW-RUNTIME')).toBe(name)
    expect(cliPipeName('C:/Users/Bo/AppData/Local/Temp/cookrew-runtime')).not.toBe(name)
    // cli/cookrew.mjs cannot import the rule, so it carries the same one.
    const cli = readFileSync(CLI, 'utf8')
    for (const piece of ["realpathSync.native(runtimeDir)", ".toLowerCase()", "createHash('sha256')", '.slice(0, 16)', 'cookrew-cli-']) {
      expect(cli).toContain(piece)
    }
  })

  it('is served once the app has narrowed it to this user, and not before', async () => {
    const pipe = testSocketPath(scratch(), 'cli.sock')
    const order: string[] = []
    const narrowPipe = vi.fn(async (path: string) => {
      order.push(`narrow ${path}`)
    })
    const deps = { ptys: { socketPath: pipe }, platform: 'win32', mygo: true, narrowPipe } as unknown as Parameters<typeof startSocketServer>[0]
    const { server, claim } = startSocketServer(deps)
    const outcome = await claim
    expect(outcome).toMatchObject({ owned: true, path: pipe })
    expect(narrowPipe).toHaveBeenCalledWith(pipe)
    expect(server.listening).toBe(true)
    outcome.release()
  })

  it('is closed, and no CLI served, when it cannot be made this user\'s alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const pipe = testSocketPath(scratch(), 'cli.sock')
    const narrowPipe = vi.fn(async () => {
      throw new Error('the app is not there to answer')
    })
    const deps = { ptys: { socketPath: pipe }, platform: 'win32', mygo: true, narrowPipe } as unknown as Parameters<typeof startSocketServer>[0]
    const { server, claim } = startSocketServer(deps)
    const outcome = await claim
    expect(outcome.owned).toBe(false)
    expect(outcome.reason).toMatch(/could not be made this user's alone/)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(server.listening).toBe(false)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('is left to the Cookrew that already serves it, untouched', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const pipe = testSocketPath(scratch(), 'cli.sock')
    const first = startSocketServer({ ptys: { socketPath: pipe }, platform: 'win32', mygo: true, narrowPipe: async () => undefined } as unknown as Parameters<typeof startSocketServer>[0])
    const held = await first.claim
    expect(held.owned).toBe(true)
    const narrowPipe = vi.fn(async () => undefined)
    const second = startSocketServer({ ptys: { socketPath: pipe }, platform: 'win32', mygo: true, narrowPipe } as unknown as Parameters<typeof startSocketServer>[0])
    const outcome = await second.claim
    expect(outcome).toMatchObject({ owned: false, reason: 'another Cookrew serves it' })
    expect(narrowPipe).not.toHaveBeenCalled()
    held.release()
  })

  it('has a .cmd wrapper for PowerShell panes: the runtime, the script, the exit code, % doubled', () => {
    const cmd = cliCmdWrapper('C:\\run\\100%\\cookrew.mjs', 'C:\\Program Files\\Cookrew\\cookrewd.exe')
    expect(cmd.split('\r\n')[0]).toBe('@echo off')
    expect(cmd).toContain('"C:\\Program Files\\Cookrew\\cookrewd.exe" "C:\\run\\100%%\\cookrew.mjs" %*')
    expect(cmd).toContain('exit /b %ERRORLEVEL%')
    expect(cmd).not.toMatch(/[^\r]\n/)
  })
})

describe('the app on an OS with no CLI transport', () => {
  it('binds nothing, owns nothing, and says why once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const socketPath = path.join(scratch(), 'cookrew.sock')
    const deps = { ptys: { socketPath }, platform: 'win32' } as unknown as Parameters<typeof startSocketServer>[0]
    const { server, claim } = startSocketServer(deps)
    const outcome = await claim
    expect(outcome).toMatchObject({ owned: false, path: socketPath, reason: CLI_NOT_ON_WINDOWS })
    expect(server.listening).toBe(false)
    expect(existsSync(socketPath)).toBe(false)
    expect(() => outcome.release()).not.toThrow()
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toContain(CLI_NOT_ON_WINDOWS)
  })
})

describe('the CLI with no app to reach', () => {
  it('prints the very words the app uses (the CLI cannot import them)', () => {
    expect(readFileSync(CLI, 'utf8')).toContain(CLI_NOT_ON_WINDOWS)
  })

  it('on this host: a socket nobody serves asks whether the app is running', () => {
    // On Windows testSocketPath is a named pipe: the native app's transport.
    const run = spawnSync(process.execPath, [CLI, 'list'], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, COOKREW_SOCKET: testSocketPath(scratch(), 'nobody.sock'), COOKREW_TERMINAL_ID: '', COOKREW_CLI_WAIT_MS: '0', HOME: scratch() }
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toMatch(/Cannot reach the Cookrew app \(\w+\)\. Is it running\?/)
  })

  it('waits out an app that is restarting, and sends once it is back', { timeout: 15_000 }, async () => {
    const socketPath = testSocketPath(scratch(), 'later.sock')
    const child = spawn(process.execPath, [CLI, 'list'], {
      env: { ...process.env, COOKREW_SOCKET: socketPath, COOKREW_TERMINAL_ID: '', COOKREW_CLI_WAIT_MS: '10000', HOME: scratch() }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const requests: string[] = []
    const server = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        requests.push(chunk.toString('utf8'))
        socket.write(JSON.stringify({ id: 'x', ok: true, output: 'back' }) + '\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(socketPath, resolve))
    const code = await new Promise((resolve) => child.on('exit', resolve))
    server.close()
    expect(code).toBe(0)
    expect(stdout.trim()).toBe('back')
    expect(stderr).toMatch(/not answering \(ENOENT\); waiting/)
    expect(requests).toHaveLength(1)
  })

  it('follows the app to where it published its socket when the pane\'s is gone', { skip: process.platform === 'win32' }, async () => {
    const home = scratch()
    const live = path.join(scratch(), 'cookrew.sock')
    mkdirSync(path.join(home, '.cookrew'))
    writeFileSync(path.join(home, '.cookrew', 'socket'), live + '\n')
    const server = net.createServer((socket) => {
      socket.on('data', () => socket.write(JSON.stringify({ id: 'x', ok: true, output: 'moved' }) + '\n'))
    })
    await new Promise<void>((resolve) => server.listen(live, resolve))
    const child = spawn(process.execPath, [CLI, 'list'], {
      env: { ...process.env, COOKREW_SOCKET: path.join(scratch(), 'gone.sock'), COOKREW_TERMINAL_ID: '', COOKREW_CLI_WAIT_MS: '0', HOME: home }
    })
    let stdout = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    const code = await new Promise((resolve) => child.on('exit', resolve))
    server.close()
    expect(code).toBe(0)
    expect(stdout.trim()).toBe('moved')
  })

  // Windows, on any host: the CLI reads process.platform when it fails, so it is
  // faked for the CLI's process alone.
  const onWindows = (socket: string): ReturnType<typeof spawnSync> =>
    spawnSync(process.execPath, ['--import', "data:text/javascript,Object.defineProperty(process,'platform',{value:'win32'})", CLI, 'list'], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, COOKREW_SOCKET: socket, COOKREW_TERMINAL_ID: '', COOKREW_CLI_WAIT_MS: '0', HOME: scratch() }
    })

  it('on Windows: the native app\'s pipe asks whether the app is running', () => {
    const run = onWindows('\\\\.\\pipe\\cookrew-cli-0000000000000000')
    expect(run.status).toBe(1)
    expect(String(run.stderr)).toMatch(/Cannot reach the Cookrew app \(\w+\)\. Is it running\?/)
    expect(String(run.stderr)).not.toContain(CLI_NOT_ON_WINDOWS)
  })

  it('on Windows: the Electron build\'s socket file says the CLI is not there, in the words it always has', () => {
    // The Electron build serves no CLI on Windows (cliTransport · none), and its pointer
    // and its panes name a socket file: what it printed before the native app's pipe.
    const run = onWindows(path.join(scratch(), 'cookrew.sock'))
    expect(run.status).toBe(1)
    expect(String(run.stderr)).toContain(`cookrew: ${CLI_NOT_ON_WINDOWS} (`)
    expect(String(run.stderr)).not.toMatch(/Is it running/)
  })
})

describe('an app that goes away with the call unanswered', () => {
  const cut = async (argv: string[]): Promise<{ code: number | null; stderr: string }> => {
    const socketPath = testSocketPath(scratch(), 'cut.sock')
    // Takes the request and hangs up without a word, as an app restarting does.
    const server = net.createServer((socket) => socket.once('data', () => socket.destroy()))
    await new Promise<void>((resolve) => server.listen(socketPath, resolve))
    const child = spawn(process.execPath, [CLI, ...argv], {
      env: { ...process.env, COOKREW_SOCKET: socketPath, COOKREW_TERMINAL_ID: 't1', COOKREW_CLI_WAIT_MS: '0', HOME: scratch() }
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve))
    server.close()
    return { code, stderr }
  }

  it('ends a handoff as cancelled (5), never as handed back (2026-12-22: an update restart read as done)', async () => {
    const run = await cut(['browser', 'handoff', 'Card', 'Sign in'])
    expect(run.code).toBe(5)
    expect(run.stderr).toMatch(/was not handed back/)
  })

  it('fails any other call instead of ending silent and 0', async () => {
    const run = await cut(['list'])
    expect(run.code).toBe(1)
    expect(run.stderr).toMatch(/went away before it answered/)
  })
})
