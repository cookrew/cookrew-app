import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * cookrewd's shell and powerSaveBlocker on Windows (src/main/daemon/electron-shim.ts):
 * Windows has no `open` and no caffeinate, so the app opens and keeps awake for the
 * daemon (native/shell_open.go). The Mac runs its own programs, as before.
 *
 * Nothing here may run a program: on this Mac, /usr/bin/open would open the link
 * for real. spawn only records.
 */
const spawned: Array<[string, readonly string[]]> = []
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (cmd: string, args: readonly string[]) => {
      spawned.push([cmd, args])
      const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: () => true })
      queueMicrotask(() => child.emit('exit', 0))
      return child
    }
  }
})

const KEYS = ['COOKREWD_USER_DATA', 'COOKREWD_APP_ROOT', 'COOKREWD', 'COOKREWD_UPDATES', 'COOKREWD_SHELL', 'ELECTRON_RUN_AS_NODE']
let saved: Record<string, string | undefined> = {}
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
const onPlatform = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform })
}

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]))
  for (const key of KEYS) delete process.env[key]
  spawned.length = 0
})

afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform)
  vi.restoreAllMocks()
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

const load = async (nativeShell: boolean) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  if (nativeShell) process.env.COOKREWD_SHELL = 'native'
  vi.resetModules()
  const shim = await import('../src/main/daemon/electron-shim')
  const sent: Array<[string, readonly unknown[]]> = []
  shim.connectOwner((channel, args) => {
    sent.push([channel, args])
    return true
  })
  new shim.BrowserWindow({ webPreferences: { preload: '/app/out/preload/index.js' } }).loadURL('file:///app/index.html')
  sent.length = 0
  const asked: Array<[string, readonly unknown[]]> = []
  shim.setShellAsk(async (channel, args) => {
    asked.push([channel, args])
    const target = (args[0] as { target?: string } | undefined)?.target ?? ''
    if (target.includes('nope')) throw new Error('no application is associated with this file')
    return { ok: true }
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  // Only what was asked to be opened (the shim also warms the secrets key and asks who the app is).
  const opened = () => asked.filter(([channel]) => channel === '$shell:open')
  return { shim, sent, opened, settle }
}

describe('cookrewd on Windows: the app opens and keeps awake', () => {
  it('opens links, paths and the folder through the app, and a refusal comes back as Electron gives it', async () => {
    onPlatform('win32')
    const { shim, opened, settle } = await load(true)
    await expect(shim.shell.openExternal('https://cookrew.dev/pair?code=中文')).resolves.toBeUndefined()
    expect(await shim.shell.openPath('C:\\Users\\me\\notes.txt')).toBe('')
    expect(await shim.shell.openPath('C:\\nope.unknown')).toContain('no application')
    shim.shell.showItemInFolder('C:\\Users\\me\\notes.txt')
    await settle()
    expect(opened()).toEqual([
      ['$shell:open', [{ op: 'external', target: 'https://cookrew.dev/pair?code=中文' }]],
      ['$shell:open', [{ op: 'path', target: 'C:\\Users\\me\\notes.txt' }]],
      ['$shell:open', [{ op: 'path', target: 'C:\\nope.unknown' }]],
      ['$shell:open', [{ op: 'reveal', target: 'C:\\Users\\me\\notes.txt' }]]
    ])
    expect(spawned).toEqual([])
  })

  it('keeps the computer awake by the app\'s request, from start to stop, and runs no caffeinate', async () => {
    onPlatform('win32')
    const { shim, sent } = await load(true)
    const screen = shim.powerSaveBlocker.start('prevent-display-sleep')
    const agents = shim.powerSaveBlocker.start('prevent-app-suspension')
    expect(shim.powerSaveBlocker.isStarted(screen)).toBe(true)
    shim.powerSaveBlocker.stop(screen)
    shim.powerSaveBlocker.stop(screen) // stopped already: nothing more is said
    expect(shim.powerSaveBlocker.isStarted(screen)).toBe(false)
    expect(shim.powerSaveBlocker.isStarted(agents)).toBe(true)
    expect(sent).toEqual([
      ['$shell:keep-awake', [{ id: screen, display: true, on: true }]],
      ['$shell:keep-awake', [{ id: agents, display: false, on: true }]],
      ['$shell:keep-awake', [{ id: screen, on: false }]]
    ])
    expect(spawned).toEqual([])
  })

  it('without the native shell: nothing kept awake, said once, and nothing opened', async () => {
    onPlatform('win32')
    const { shim, sent } = await load(false)
    const id = shim.powerSaveBlocker.start('prevent-display-sleep')
    expect(shim.powerSaveBlocker.isStarted(id)).toBe(false)
    expect(console.error).toHaveBeenCalledWith('[cookrewd] electron.powerSaveBlocker.start is not available in the daemon')
    await expect(shim.shell.openExternal('https://cookrew.dev')).rejects.toThrow('answers no asks')
    expect(sent).toEqual([])
    expect(spawned).toEqual([])
  })

  it('leaves the Mac to its own programs: /usr/bin/open and caffeinate, as before', async () => {
    onPlatform('darwin')
    const { shim, sent, opened } = await load(true)
    await shim.shell.openExternal('https://cookrew.dev')
    const id = shim.powerSaveBlocker.start('prevent-display-sleep')
    expect(spawned).toEqual([
      ['/usr/bin/open', ['https://cookrew.dev']],
      ['/usr/bin/caffeinate', ['-d', '-i', '-w', String(process.pid)]]
    ])
    expect(typeof id).toBe('number')
    expect(opened()).toEqual([])
    expect(sent).toEqual([])
  })
})
