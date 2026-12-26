import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, hostname, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bundledResources, isolationProblems, liveUserDataOf } from '../src/main/daemon/isolation'
import { windowsHandFor } from '../src/main/windows-input'
import { DIAL_READERS, turnParsersDigest } from '../scripts/turn-parsers-digest.mjs'

/**
 * cookrewd's `electron` (src/main/daemon/electron-shim.ts) and its boot guard
 * (src/main/daemon/isolation.ts): the answers the main process gets when no
 * window exists, and the rule that keeps a daemon off the live fleet.
 */

const LIVE_USER_DATA = path.join(homedir(), 'Library', 'Application Support', 'cookrew')
const DAEMON_KEYS = ['COOKREWD_USER_DATA', 'COOKREWD_APP_ROOT', 'COOKREWD', 'COOKREWD_UPDATES', 'COOKREWD_SHELL', 'ELECTRON_RUN_AS_NODE']
let saved: Record<string, string | undefined> = {}

const load = async () => {
  vi.resetModules()
  return import('../src/main/daemon/electron-shim')
}

beforeEach(() => {
  saved = Object.fromEntries(DAEMON_KEYS.map((key) => [key, process.env[key]]))
  for (const key of DAEMON_KEYS) delete process.env[key]
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const key of DAEMON_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

describe('cookrewd boot guard', () => {
  const isolated = { COOKREWD_USER_DATA: '/tmp/cookrewd-x', PATH: '/usr/bin:/bin' }
  const noHerdr = (): boolean => false

  it('lets an isolated daemon boot', () => {
    expect(isolationProblems({ env: isolated, liveUserData: LIVE_USER_DATA, exists: noHerdr })).toEqual([])
  })

  it('refuses without its own userData, or with the live one', () => {
    expect(isolationProblems({ env: { PATH: '/usr/bin' }, liveUserData: LIVE_USER_DATA, exists: noHerdr })).toHaveLength(1)
    expect(
      isolationProblems({ env: { ...isolated, COOKREWD_USER_DATA: LIVE_USER_DATA + '/' }, liveUserData: LIVE_USER_DATA, exists: noHerdr })
    ).toHaveLength(1)
  })

  it('refuses when herdr is reachable on PATH or by its socket', () => {
    const herdrIn = (dir: string) => (file: string) => file === path.join(dir, 'herdr')
    // PATH as this host writes it: isolation.ts splits on path.delimiter (';' on Windows).
    const withHerdr = { ...isolated, PATH: ['/usr/bin', '/Users/me/.local/bin'].join(path.delimiter) }
    expect(isolationProblems({ env: withHerdr, liveUserData: LIVE_USER_DATA, exists: herdrIn('/Users/me/.local/bin') })[0]).toMatch(/herdr is reachable/)
    expect(isolationProblems({ env: { ...isolated, HERDR_SOCKET_PATH: '/x' }, liveUserData: LIVE_USER_DATA, exists: noHerdr })).toHaveLength(1)
    expect(
      isolationProblems({ env: { ...withHerdr, COOKREWD_ALLOW_HERDR: '1' }, liveUserData: LIVE_USER_DATA, exists: herdrIn('/Users/me/.local/bin') })
    ).toEqual([])
  })

  // P8: the shipped MyGo app's own daemon is the live app — and only from inside the bundle.
  const BUNDLED = '/Applications/Cookrew.app/Contents/Resources/app.asar/out/daemon/index.js'
  it('knows the bundle by where its entry lies', () => {
    expect(bundledResources(BUNDLED)).toBe('/Applications/Cookrew.app/Contents/Resources')
    expect(bundledResources('/Users/me/cookrew-app/out/daemon/index.js')).toBeNull()
    expect(bundledResources('/x/Cookrew.app/Contents/Resources/app.asar/out/main/index.js')).toBeNull()
    // The plain-node bundle: the app unpacked beside the runtime (mygo-graft.cjs).
    expect(bundledResources('/Applications/Cookrew.app/Contents/Resources/app/out/daemon/index.js')).toBe('/Applications/Cookrew.app/Contents/Resources')
    expect(bundledResources('/x/Cookrew.app/Contents/Resources/apps/out/daemon/index.js')).toBeNull()
    expect(bundledResources('/x/Cookrew.app/Contents/Resources/app/out/main/index.js')).toBeNull()
  })

  // The Linux build is a folder (mygo-graft-linux.cjs): cookrewd beside resources/app.
  const LINUX = '/opt/cookrew/resources/app/out/daemon/index.js'
  const runtimeAt = (dir: string) => (file: string): boolean => file === `${dir}/cookrewd`
  it('knows the Linux folder by its entry and the runtime beside it', () => {
    expect(bundledResources(LINUX, 'linux', runtimeAt('/opt/cookrew'))).toBe('/opt/cookrew/resources')
    // No cookrewd beside it: a checkout or a copy, never the live app.
    expect(bundledResources(LINUX, 'linux', () => false)).toBeNull()
    expect(bundledResources('/home/me/cookrew-app/out/daemon/index.js', 'linux', () => true)).toBeNull()
    expect(bundledResources('/opt/cookrew/resources/app.asar/out/daemon/index.js', 'linux', () => true)).toBeNull()
    expect(bundledResources('/opt/cookrew/resources/app/out/main/index.js', 'linux', () => true)).toBeNull()
    // Only on Linux: the Mac's bundle is a .app, whatever lies beside a folder.
    expect(bundledResources(LINUX, 'darwin', () => true)).toBeNull()
    expect(bundledResources(BUNDLED, 'linux', () => false)).toBe('/Applications/Cookrew.app/Contents/Resources')
    const live = { COOKREWD_RELEASE: '1', PATH: '/usr/bin' }
    expect(isolationProblems({ env: live, liveUserData: '/home/user/.config/cookrew', exists: runtimeAt('/opt/cookrew'), entry: LINUX, platform: 'linux' })).toEqual([])
    expect(isolationProblems({ env: live, liveUserData: '/home/user/.config/cookrew', exists: () => false, entry: LINUX, platform: 'linux' })).toHaveLength(1)
  })

  // Joined with this host's separator (the windows-2022 leg runs it too).
  it('names the live userData where Electron kept it on each system', () => {
    expect(liveUserDataOf('darwin', '/Users/me', {})).toBe(path.join('/Users/me', 'Library', 'Application Support', 'cookrew'))
    expect(liveUserDataOf('linux', '/home/user', {})).toBe(path.join('/home/user', '.config', 'cookrew'))
    expect(liveUserDataOf('linux', '/home/user', { XDG_CONFIG_HOME: '/srv/conf' })).toBe(path.join('/srv/conf', 'cookrew'))
    // A relative XDG_CONFIG_HOME is invalid by the spec, and Electron ignores it too.
    expect(liveUserDataOf('linux', '/home/user', { XDG_CONFIG_HOME: 'conf' })).toBe(path.join('/home/user', '.config', 'cookrew'))
  })

  it('lets the bundle\'s own daemon boot as the live app, herdr and all', () => {
    const live = { COOKREWD_RELEASE: '1', COOKREWD_USER_DATA: LIVE_USER_DATA, PATH: '/Users/me/.local/bin:/usr/bin' }
    expect(isolationProblems({ env: live, liveUserData: LIVE_USER_DATA, exists: (file: string) => file === path.join('/Users/me/.local/bin', 'herdr'), entry: BUNDLED })).toEqual([])
    expect(isolationProblems({ env: { ...live, COOKREWD_USER_DATA: undefined }, liveUserData: LIVE_USER_DATA, exists: noHerdr, entry: BUNDLED })).toEqual([])
  })

  it('refuses the release boot to a checkout', () => {
    const live = { COOKREWD_RELEASE: '1', COOKREWD_USER_DATA: '/tmp/cookrewd-x', PATH: '/usr/bin' }
    expect(isolationProblems({ env: live, liveUserData: LIVE_USER_DATA, exists: noHerdr, entry: '/Users/me/cookrew-app/out/daemon/index.js' })[0]).toMatch(/outside Cookrew\.app/)
    expect(isolationProblems({ env: live, liveUserData: LIVE_USER_DATA, exists: noHerdr })).toHaveLength(1)
  })
})

describe('cookrewd electron shim', () => {
  it('keeps the paths Electron uses for this app', async () => {
    const { app } = await load()
    expect(app.getPath('userData')).toBe(LIVE_USER_DATA)
    expect(app.getPath('home')).toBe(homedir())
    expect(app.isPackaged).toBe(false)
    expect(app.getVersion()).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('takes its userData from the launcher, then clears the daemon variables from the environment', async () => {
    process.env.COOKREWD_USER_DATA = '/tmp/cookrewd-test-userdata'
    process.env.ELECTRON_RUN_AS_NODE = '1'
    process.env.COOKREWD = '1'
    const signalsBefore = process.listenerCount('SIGTERM')
    const { app } = await load()
    expect(app.getPath('userData')).toBe('/tmp/cookrewd-test-userdata')
    expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(process.env.COOKREWD_USER_DATA).toBeUndefined()
    // COOKREWD=1 installs the quit-on-signal handlers; remove them again.
    const added = process.listeners('SIGTERM').slice(signalsBefore)
    expect(added).toHaveLength(1)
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      for (const listener of process.listeners(signal).slice(signal === 'SIGTERM' ? signalsBefore : 0)) {
        if (added.includes(listener) || signal !== 'SIGTERM') process.removeListener(signal, listener as () => void)
      }
    }
  })

  it('installs no signal handler unless it is the daemon', async () => {
    const before = process.listenerCount('SIGTERM')
    await load()
    expect(process.listenerCount('SIGTERM')).toBe(before)
  })

  it('emits ready once however often whenReady is asked', async () => {
    const { app } = await load()
    const ready = vi.fn()
    app.on('ready', ready)
    await app.whenReady()
    await app.whenReady()
    expect(ready).toHaveBeenCalledOnce()
  })

  it('quits in Electron\'s order and honours a prevented before-quit', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const { app } = await load()
    const order: string[] = []
    const stop = (event: { preventDefault: () => void }) => {
      order.push('before-quit')
      event.preventDefault()
    }
    app.on('before-quit', stop)
    app.quit()
    expect(exit).not.toHaveBeenCalled()
    app.off('before-quit', stop)
    app.on('before-quit', () => order.push('before-quit'))
    app.on('will-quit', () => order.push('will-quit'))
    app.on('quit', () => order.push('quit'))
    app.quit()
    expect(order).toEqual(['before-quit', 'before-quit', 'will-quit', 'quit'])
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('exits with no quit events, as Electron\'s app.exit does', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const { app } = await load()
    const heard = vi.fn()
    app.on('will-quit', heard)
    app.on('quit', heard)
    app.exit(3)
    expect(heard).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(3)
  })

  it('records the IPC channels main registers, for the HTTP inventory', async () => {
    const { ipcMain, daemonIpcChannels } = await load()
    ipcMain.handle('pty:list', () => [])
    ipcMain.handle('workspace:get', () => null)
    ipcMain.removeHandler('pty:list')
    expect(daemonIpcChannels()).toEqual(['workspace:get'])
  })

  it('names a member nobody implemented, once, and does not throw', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { app } = await load()
    const loose = app as unknown as { setBadgeCount: () => unknown }
    expect(() => loose.setBadgeCount()).not.toThrow()
    loose.setBadgeCount()
    const said = errors.mock.calls.map((call) => String(call[0]))
    expect(said.filter((line) => line.includes('app.setBadgeCount'))).toHaveLength(1)
  })

  it('never makes a loud object thenable, so awaiting one does not hang', async () => {
    const { app, safeStorage } = await load()
    expect((app as unknown as { then?: unknown }).then).toBeUndefined()
    await expect(Promise.resolve(safeStorage)).resolves.toBe(safeStorage)
  })

  it('cancels a picker and refuses a question rather than answering for the person', async () => {
    const { dialog, systemPreferences } = await load()
    await expect(dialog.showOpenDialog()).resolves.toEqual({ canceled: true, filePaths: [] })
    await expect(dialog.showMessageBox()).rejects.toThrow(/no screen/)
    await expect(systemPreferences.promptTouchID()).rejects.toThrow(/no Touch ID/)
    expect(systemPreferences.canPromptTouchID()).toBe(false)
  })

  it('says encryption is unavailable rather than pretending', async () => {
    const { safeStorage } = await load()
    expect(safeStorage.isEncryptionAvailable()).toBe(false)
    expect(() => safeStorage.encryptString('x')).toThrow(/not available/)
  })

  it('opens no window and has none, and an unknown window member is loud, not a crash', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { BrowserWindow, Tray } = await load()
    const window = new BrowserWindow()
    expect(window.isDestroyed()).toBe(true)
    expect(BrowserWindow.getAllWindows()).toEqual([])
    expect(() => (window as unknown as { setTitle: (t: string) => void }).setTitle('x')).not.toThrow()
    expect(() => new Tray().setTitle('x')).not.toThrow()
  })

  // index.ts broadcasts skin:changed over BrowserWindow.getAllWindows(): the owner window is
  // among them, so a pick from the phone reaches the native app across the link as it happens.
  it('lists the owner window, and a broadcast over every window reaches the owner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { BrowserWindow, connectOwner } = await load()
    const sent: Array<[string, readonly unknown[]]> = []
    connectOwner((channel, args) => {
      sent.push([channel, args])
      return true
    })
    expect(BrowserWindow.getAllWindows()).toEqual([])
    new BrowserWindow() // a capture host or popout: not the owner's, not listed
    const owner = new BrowserWindow({ webPreferences: { preload: '/app/out/preload/index.js' } })
    expect(BrowserWindow.getAllWindows()).toEqual([owner])
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) window.webContents.send('skin:changed', 'riso')
    }
    expect(sent).toEqual([['skin:changed', ['riso']]])
  })

  it('says the shell installs updates only when its launcher said so', async () => {
    expect((await load()).app.shellInstallsUpdates).toBe(false)
    process.env.COOKREWD_UPDATES = '1'
    const { app } = await load()
    expect(app.shellInstallsUpdates).toBe(true)
    // The switch leaves the environment with the daemon's others: panes never see it.
    expect(process.env.COOKREWD_UPDATES).toBeUndefined()
  })

  it('tells main there is no native shell to ask when none launched it', async () => {
    const { app } = await load()
    expect(app.nativeShell).toBe(false)
    await expect(app.shellAsk('$shell:input', [{ op: 'state' }])).rejects.toThrow('answers no asks')
    expect(windowsHandFor('win32', app)).toBeNull()
  })

  it('says it is the daemon only when its launcher did (windows-panes.ts · runsAsDaemon)', async () => {
    expect((await load()).app.runsAsDaemon).toBe(false)
    process.env.COOKREWD = '1'
    const signalsBefore = Object.fromEntries((['SIGTERM', 'SIGINT', 'SIGHUP'] as const).map((s) => [s, process.listenerCount(s)]))
    const { app } = await load()
    expect(app.runsAsDaemon).toBe(true)
    expect(process.env.COOKREWD).toBeUndefined()
    // COOKREWD=1 installs the quit-on-signal handlers; remove them again.
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      for (const listener of process.listeners(signal).slice(signalsBefore[signal])) process.removeListener(signal, listener as () => void)
    }
  })

  // THE NATIVE SHELL'S SERVICES: notifications, the menu bar item, focus and relaunch go to
  // the owner as $shell:* events; its answers come back by the owner link only.
  describe('under the native shell', () => {
    const native = async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      process.env.COOKREWD_SHELL = 'native'
      const shim = await load()
      const sent: Array<[string, readonly unknown[]]> = []
      shim.connectOwner((channel, args) => {
        sent.push([channel, args])
        return true
      })
      // Boot is done once the owner window has loaded its page.
      new shim.BrowserWindow({ webPreferences: { preload: '/app/out/preload/index.js' } }).loadURL('file:///app/index.html')
      sent.length = 0
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
      return { shim, sent, settle }
    }

    it("lets main see the native shell and ask the app's hands (windows-input.ts · windowsHandFor)", async () => {
      const { shim } = await native()
      expect(shim.app.nativeShell).toBe(true)
      const ask = vi.fn(async (_channel: string, _args: readonly unknown[]): Promise<unknown> => ({ locked: false, desktop: 'Default' }))
      shim.setShellAsk(ask)
      try {
        const hand = windowsHandFor('win32', shim.app)
        await expect(hand?.session()).resolves.toEqual({ locked: false })
        expect(ask).toHaveBeenCalledWith('$shell:input', [{ op: 'state' }])
      } finally {
        shim.setShellAsk(null)
      }
    })

    it('shows a notification there, and hears its click and refusal back by id', async () => {
      const { shim, sent, settle } = await native()
      expect(shim.Notification.isSupported()).toBe(true)
      const note = new shim.Notification({ title: 'Planner needs you', body: '中文 ✓', silent: true })
      const clicked = vi.fn()
      const failed = vi.fn()
      note.on('click', clicked)
      note.on('failed', failed)
      note.show()
      expect(sent).toEqual([['$shell:notify', [{ id: note.id, title: 'Planner needs you', body: '中文 ✓', silent: true }]]])
      shim.ownerDispatch.send('$shell:notification', [note.id, 'click'])
      shim.ownerDispatch.send('$shell:notification', ['someone-else', 'click'])
      await settle()
      expect(clicked).toHaveBeenCalledTimes(1)
      shim.ownerDispatch.send('$shell:notification', [note.id, 'failed', 'not allowed'])
      await settle()
      expect(failed).toHaveBeenCalledWith({}, 'not allowed')
      // Answered for good: a late click finds nothing.
      shim.ownerDispatch.send('$shell:notification', [note.id, 'click'])
      await settle()
      expect(clicked).toHaveBeenCalledTimes(1)
    })

    it('draws the tray there and runs the row chosen', async () => {
      const { shim, sent, settle } = await native()
      const stop = vi.fn()
      const tray = new shim.Tray()
      tray.setTitle('● Remote')
      tray.setContextMenu(shim.Menu.buildFromTemplate([{ label: 'Ada is on this Mac', enabled: false }, { type: 'separator' }, { label: 'Stop', click: stop }]))
      expect(sent.at(-1)).toEqual(['$shell:tray', [{ title: '● Remote', tooltip: '', items: [
        { label: 'Ada is on this Mac', separator: false, enabled: false },
        { label: '', separator: true, enabled: false },
        { label: 'Stop', separator: false, enabled: true }
      ] }]])
      shim.ownerDispatch.send('$shell:tray-click', [0])
      shim.ownerDispatch.send('$shell:tray-click', [2])
      await settle()
      expect(stop).toHaveBeenCalledTimes(1)
      tray.destroy()
      expect(sent.at(-1)).toEqual(['$shell:tray', [null]])
    })

    it('emits links, second launches and power on main\'s own emitters, nothing else', async () => {
      const { shim, settle } = await native()
      const opened = vi.fn()
      const second = vi.fn()
      const resumed = vi.fn()
      shim.app.on('open-url', opened)
      shim.app.on('second-instance', second)
      shim.powerMonitor.on('resume', resumed)
      const ipc = vi.fn()
      shim.ipcMain.on('$shell:open-url', ipc)
      shim.ownerDispatch.send('$shell:open-url', ['cookrew://join/İstanbul'])
      shim.ownerDispatch.send('$shell:second-instance', [['/Applications/Cookrew.app/Contents/MacOS/Cookrew', 'cookrew://x', 3]])
      shim.ownerDispatch.send('$shell:power', ['resume'])
      shim.ownerDispatch.send('$shell:power', ['shutdown'])
      await settle()
      expect(opened.mock.calls[0][1]).toBe('cookrew://join/İstanbul')
      expect(second.mock.calls[0][1]).toEqual(['/Applications/Cookrew.app/Contents/MacOS/Cookrew', 'cookrew://x'])
      expect(resumed).toHaveBeenCalledTimes(1)
      expect(ipc).not.toHaveBeenCalled()
    })

    it('is focused as its app says, so the notifier speaks while it is not', async () => {
      const { shim } = await native()
      const win = shim.BrowserWindow.getAllWindows()[0]
      expect(win.isFocused()).toBe(true)
      shim.ownerDispatch.window('window', 'blur', [{}])
      expect(win.isFocused()).toBe(false)
      shim.ownerDispatch.window('window', 'focus', [{}])
      expect(win.isFocused()).toBe(true)
    })

    it('shows the app\'s screens, and takes their frames from it', async () => {
      const { shim, sent, settle } = await native()
      const asked: Array<[string, readonly unknown[]]> = []
      shim.setShellAsk(async (channel, args) => {
        asked.push([channel, args])
        const op = (args[0] as { op?: string })?.op
        if (op === 'displays') {
          return { displays: [
            { id: '1', x: 0, y: 0, width: 1512, height: 982, scaleFactor: 2 },
            { id: '2', x: 1512, y: 0, width: 1920, height: 1080, scaleFactor: 1 }
          ], primary: '1' }
        }
        if (op === 'frames') {
          return { frames: [
            { displayId: '1', jpeg: new Uint8Array([0xff, 0xd8, 1]), width: 1280, height: 831 },
            { displayId: '2', jpeg: null, width: 0, height: 0 }
          ] }
        }
        return { jpeg: new Uint8Array([0xff, 0xd8, 9]), width: 860, height: 537, png: new Uint8Array([0x89]) }
      })
      // The screens are a synchronous read, so they are a cache the app fills.
      expect(shim.screen.getAllDisplays()).toEqual([])
      await settle()
      const list = shim.screen.getAllDisplays() as Array<{ id: number; bounds: { width: number }; scaleFactor: number }>
      expect(list.map((d) => d.id)).toEqual([1, 2])
      expect(list[0].bounds.width).toBe(1512)
      expect((shim.screen.getPrimaryDisplay() as { id: number }).id).toBe(1)
      expect(sent.some(([channel]) => channel.startsWith('$shell:'))).toBe(false) // asks are not events

      const sources = (await shim.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 1280 } })) as Array<{
        display_id: string
        thumbnail: { isEmpty(): boolean; getSize(): { width: number }; toJPEG(): Buffer }
      }>
      expect(asked.at(-1)).toEqual(['$shell:screen', [{ op: 'frames', maxSide: 1280 }]])
      expect(sources.map((s) => s.display_id)).toEqual(['1', '2'])
      expect(sources[0].thumbnail.isEmpty()).toBe(false)
      expect(sources[0].thumbnail.getSize()).toEqual({ width: 1280, height: 831 })
      expect([...sources[0].thumbnail.toJPEG()]).toEqual([0xff, 0xd8, 1])
      expect(sources[1].thumbnail.isEmpty()).toBe(true)

      // The window's picture: a shot asks for its width and gets a JPEG of it.
      const shot = await shim.BrowserWindow.getAllWindows()[0].webContents.capturePage({ x: 1, y: 2, width: 300, height: 200 }, 860)
      expect(asked.at(-1)).toEqual(['$shell:capture', [{ op: 'window', rect: { x: 1, y: 2, width: 300, height: 200 }, maxWidth: 860 }]])
      expect(shot.getSize()).toEqual({ width: 860, height: 537 })
      expect([...shot.toJPEG()]).toEqual([0xff, 0xd8, 9])
    })

    it('puts a question to the person through the app, and hears the screen grant', async () => {
      const { shim, settle } = await native()
      const asked: Array<[string, readonly unknown[]]> = []
      shim.setShellAsk(async (channel, args) => {
        asked.push([channel, args])
        if (channel === '$shell:grant') return { status: 'granted' }
        return { response: 1 }
      })
      const answer = await shim.dialog.showMessageBox({
        type: 'question',
        title: 'Restart Cookrew?',
        message: 'Agents keep running.',
        detail: 'Asks in flight are cut off.',
        buttons: ['Restart Cookrew', 'Later'],
        defaultId: 0,
        cancelId: 1
      })
      expect(asked.at(-1)).toEqual(['$shell:dialog', [{
        op: 'message', type: 'question', title: 'Restart Cookrew?', text: 'Agents keep running.',
        detail: 'Asks in flight are cut off.', buttons: ['Restart Cookrew', 'Later'], defaultId: 0, cancelId: 1
      }]])
      expect(answer).toEqual({ response: 1, checkboxChecked: false })

      // The grant is a cache main reads synchronously, warmed when the app connects:
      // a card's first read is already the app's answer, not "unknown".
      expect(asked.some(([channel, args]) => channel === '$shell:grant' && (args[0] as { name?: string }).name === 'screen')).toBe(true)
      expect(shim.systemPreferences.getMediaAccessStatus('screen')).toBe('granted')
      expect(shim.systemPreferences.getMediaAccessStatus('camera')).toBe('unknown')
    })

    it('answers unknown until the app has answered, and settleGrants waits for that answer', async () => {
      const { shim } = await native()
      let answer: (value: unknown) => void = () => undefined
      const asked: string[] = []
      shim.setShellAsk((channel, args) => {
        if (channel !== '$shell:grant') return Promise.resolve(null)
        const name = (args[0] as { name?: string }).name ?? ''
        asked.push(name)
        if (name !== 'screen') return Promise.resolve({ status: 'granted' })
        return new Promise((resolve) => {
          answer = resolve
        })
      })
      // Asked at connect, not answered yet: main's synchronous read has nothing to say.
      expect(shim.systemPreferences.getMediaAccessStatus('screen')).toBe('unknown')
      const settled = (shim.systemPreferences as unknown as { settleGrants(): Promise<void> }).settleGrants()
      let done = false
      void settled.then(() => {
        done = true
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(done).toBe(false)
      answer({ status: 'granted' })
      await settled
      expect(shim.systemPreferences.getMediaAccessStatus('screen')).toBe('granted')
      // One ask served the connect, the read and the settle.
      expect(asked.filter((name) => name === 'screen')).toHaveLength(1)
    })

    it('seals with the app\'s key, in the app\'s format, and refuses another\'s', async () => {
      const { shim, settle } = await native()
      const key = Buffer.alloc(32, 7).toString('base64')
      shim.setShellAsk(async (channel, args) => {
        const op = (args[0] as { op?: string })?.op
        if (channel === '$shell:secrets' && op === 'key') return { key }
        if (channel === '$shell:secrets') return { available: true }
        return null
      })
      // Synchronous to main's code, so the key is a cache the app fills.
      expect(() => shim.safeStorage.encryptString('too early')).toThrow(/has not given its key/)
      await settle()
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(true)

      const box = shim.safeStorage.encryptString('sk-live-中文 🙂')
      // The app's format: AES-256-GCM, 12-byte nonce, 16-byte tag.
      expect(box.length).toBe(12 + Buffer.byteLength('sk-live-中文 🙂', 'utf8') + 16)
      expect(shim.safeStorage.decryptString(box)).toBe('sk-live-中文 🙂')
      // Twice is different: the nonce is fresh each time.
      expect(shim.safeStorage.encryptString('x').equals(shim.safeStorage.encryptString('x'))).toBe(false)

      // Another key's value, a value cut short, and noise: refused with words.
      const other = Buffer.alloc(32, 9)
      const foreign = Buffer.from('a value sealed elsewhere')
      expect(() => shim.safeStorage.decryptString(foreign)).toThrow(/another key|not sealed/)
      expect(() => shim.safeStorage.decryptString(Buffer.alloc(4))).toThrow(/not sealed by Cookrew/)
      expect(other.length).toBe(32)
    })

    it('seals once the app is there, though main asked before it was (boot: secrets.migrate)', async () => {
      const { shim, settle } = await native()
      // Boot: main's first secrets call comes before the app's link is up.
      shim.setShellAsk(null)
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      await settle()
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      // The app connects and answers: that early "not there" must not stick.
      const key = Buffer.alloc(32, 3).toString('base64')
      shim.setShellAsk(async (channel, args) => (channel === '$shell:secrets' && (args[0] as { op?: string })?.op === 'key' ? { key } : null))
      await settle()
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(true)
      expect(shim.safeStorage.decryptString(shim.safeStorage.encryptString('sk-after-boot'))).toBe('sk-after-boot')
    })

    it('tries the key again when the app connects again after a refusal', async () => {
      const { shim, settle } = await native()
      shim.setShellAsk(async () => {
        throw new Error('the keychain is locked')
      })
      await settle()
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      const key = Buffer.alloc(32, 4).toString('base64')
      shim.setShellAsk(async () => ({ key }))
      await settle()
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(true)
    })

    it('asks again a while after a refusal or a timeout, with no reconnect (setShellAsk runs once)', async () => {
      const { shim, settle } = await native()
      let refuse = true
      const key = Buffer.alloc(32, 5).toString('base64')
      let asked = 0
      shim.setShellAsk(async (channel) => {
        if (channel !== '$shell:secrets') return null
        asked++
        if (refuse) throw new Error('the owner did not answer $shell:secrets within 10000 ms')
        return { key }
      })
      await settle()
      refuse = false
      // Within the wait: not asked again, however often main looks.
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      expect(asked).toBe(1)
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + shim.SECRETS_RETRY_MS + 1)
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      await settle()
      expect(asked).toBe(2)
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(true)
    })

    it('says it cannot seal when the app has no key', async () => {
      const { shim, settle } = await native()
      shim.setShellAsk(async () => {
        throw new Error('the keychain refused the item')
      })
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      await settle()
      expect(shim.safeStorage.isEncryptionAvailable()).toBe(false)
      expect(() => shim.safeStorage.encryptString('x')).toThrow()
    })

    it('hears the accessibility grant too, and not the camera', async () => {
      const { shim, settle } = await native()
      const asked: string[] = []
      shim.setShellAsk(async (channel, args) => {
        asked.push(`${channel}:${(args[0] as { name?: string })?.name ?? ''}`)
        return { status: 'granted' }
      })
      expect(shim.systemPreferences.isTrustedAccessibilityClient(false)).toBe(false)
      await settle()
      expect(shim.systemPreferences.isTrustedAccessibilityClient(false)).toBe(true)
      expect(asked).toContain('$shell:grant:accessibility')
      // The screen grant is still its own question.
      shim.systemPreferences.getMediaAccessStatus('screen')
      await settle()
      expect(asked).toContain('$shell:grant:screen')
    })

    it('offers Touch ID as the app answers, warmed at connect, and draws nothing to read it', async () => {
      const { shim, settle } = await native()
      const ops: string[] = []
      shim.setShellAsk(async (channel, args) => {
        if (channel === '$shell:touchid') ops.push((args[0] as { op?: string })?.op ?? '')
        return channel === '$shell:touchid' ? { available: true } : null
      })
      await settle()
      // The lock screen's first status read already knows: no false on the first press.
      expect(shim.systemPreferences.canPromptTouchID()).toBe(true)
      expect(ops).toEqual(['available'])
    })

    it('resolves on a finger and rejects on a cancel, a wrong finger, or no sensor', async () => {
      const { shim, settle } = await native()
      const asked: Array<{ args: readonly unknown[]; timeoutMs?: number }> = []
      let finger = 'approved'
      shim.setShellAsk(async (channel, args, timeoutMs) => {
        if (channel !== '$shell:touchid') return null
        if ((args[0] as { op?: string })?.op === 'available') return { available: true }
        asked.push({ args, timeoutMs })
        return { result: finger }
      })
      await settle()
      await expect(shim.systemPreferences.promptTouchID('unlock Cookrew')).resolves.toBeUndefined()
      expect(asked[0].args[0]).toEqual({ op: 'prompt', reason: 'unlock Cookrew' })
      // A person's finger is not a frame: the ask waits longer than the link's 10 s.
      expect(asked[0].timeoutMs).toBeGreaterThanOrEqual(90_000)
      for (const no of ['cancelled', 'refused']) {
        finger = no
        await expect(shim.systemPreferences.promptTouchID('unlock Cookrew')).rejects.toThrow(no)
        expect(shim.systemPreferences.canPromptTouchID()).toBe(true)
      }
      finger = 'unavailable'
      await expect(shim.systemPreferences.promptTouchID('unlock Cookrew')).rejects.toThrow(/unavailable/)
      // The sensor went (a lid closed): the password is offered again at once.
      expect(shim.systemPreferences.canPromptTouchID()).toBe(false)
    })

    it('waits for a person on a dialog, not the link\'s 10 s', async () => {
      const { shim } = await native()
      let waited: number | undefined
      shim.setShellAsk(async (channel, _args, timeoutMs) => {
        if (channel === '$shell:dialog') waited = timeoutMs
        return { response: 0 }
      })
      await expect(shim.dialog.showMessageBox({ message: 'Restart?', buttons: ['Restart', 'Cancel'] })).resolves.toMatchObject({ response: 0 })
      expect(waited).toBeGreaterThanOrEqual(60_000)
    })

    it('raises the accessibility prompt, and knows which app to name', async () => {
      const { shim, settle } = await native()
      const asked: Array<[string, readonly unknown[]]> = []
      let axCalls = 0
      shim.setShellAsk(async (channel, args) => {
        asked.push([channel, args])
        if (channel === '$shell:identity') return { name: 'Cookrew', bundle: 'dev.cookrew.app', exe: '/Applications/Cookrew.app/Contents/MacOS/Cookrew', packaged: true }
        if (channel === '$shell:grant') {
          const a = args[0] as { name?: string; prompt?: boolean }
          if (a.name === 'accessibility' && a.prompt === true) {
            axCalls += 1
            return { status: 'denied' }
          }
          return { status: 'denied' }
        }
        return null
      })
      // Asking WITH the prompt is what lists the app in Settings.
      expect(shim.systemPreferences.isTrustedAccessibilityClient(true)).toBe(false)
      await settle()
      expect(axCalls).toBe(1)
      expect(asked.some(([c, a]) => c === '$shell:grant' && (a[0] as { prompt?: boolean })?.prompt === true)).toBe(true)
      // The identity: the name System Settings will list.
      expect(shim.app.shellIdentity()).toEqual({ name: 'Cookrew', bundle: 'dev.cookrew.app', exe: '/Applications/Cookrew.app/Contents/MacOS/Cookrew', packaged: true })
    })

    it('asks the shell to focus the window and to relaunch', async () => {
      const { shim, sent } = await native()
      shim.app.relaunch()
      shim.BrowserWindow.getAllWindows()[0].focus()
      expect(sent).toEqual([['$shell:relaunch', []], ['$shell:focus', []]])
    })

    // The scheme is the app's: it declares cookrew:// and claims it at launch
    // (native/shell_desktop.go). Main's own claim (index.ts · registerDeepLinkScheme)
    // has nothing to do here, and nothing failed: no "could not register" at boot.
    it('leaves cookrew:// to the app, and says the claim is not the daemon\'s to fail', async () => {
      const { shim, sent } = await native()
      expect(shim.app.setAsDefaultProtocolClient('cookrew')).toBe(true)
      expect(sent).toEqual([])
    })

    // THE CLIPBOARD ON WINDOWS (W3): no pbcopy or pbpaste there, so the app's hands do it
    // ($shell:clipboard, an ask). An ask is not synchronous: a read is readTextAsync.
    describe('the clipboard', () => {
      const on = async (platform: NodeJS.Platform) => {
        const real = Object.getOwnPropertyDescriptor(process, 'platform')!
        Object.defineProperty(process, 'platform', { ...real, value: platform })
        try {
          return await native()
        } finally {
          Object.defineProperty(process, 'platform', real)
        }
      }

      it('is the app\'s on Windows: read and written through it, Chinese whole', async () => {
        const { shim, sent, settle } = await on('win32')
        const asked: Array<[string, readonly unknown[]]> = []
        let held = '剪贴板：你好 𠀀'
        shim.setShellAsk(async (channel, args) => {
          // The shim warms its own asks (identity, the secrets key) as the link comes: only the clipboard's are counted.
          if (channel !== '$shell:clipboard') return null
          asked.push([channel, args])
          const a = args[0] as { op?: string; text?: string }
          if (a.op === 'write') held = a.text ?? ''
          return a.op === 'read' ? { text: held } : {}
        })
        expect(await shim.clipboard.readTextAsync?.()).toBe('剪贴板：你好 𠀀')
        shim.clipboard.writeText('写入：世界\r\n')
        await settle()
        expect(held).toBe('写入：世界\r\n')
        expect(await shim.clipboard.readTextAsync?.()).toBe('写入：世界\r\n')
        expect(asked).toEqual([
          ['$shell:clipboard', [{ op: 'read' }]],
          ['$shell:clipboard', [{ op: 'write', text: '写入：世界\r\n' }]],
          ['$shell:clipboard', [{ op: 'read' }]]
        ])
        // A synchronous read cannot ask: it answers nothing rather than a guess.
        expect(shim.clipboard.readText()).toBe('')
        expect(sent.filter(([channel]) => channel.startsWith('$shell:'))).toEqual([]) // asks, not events
      })

      it('reads nothing, and throws nothing, when the app cannot answer', async () => {
        const { shim, settle } = await on('win32')
        shim.setShellAsk(async () => {
          throw new Error('the clipboard is busy')
        })
        expect(await shim.clipboard.readTextAsync?.()).toBe('')
        shim.clipboard.writeText('x')
        await settle()
      })

      it('is the daemon\'s own on a Mac: nothing to ask, no readTextAsync', async () => {
        const { shim } = await on('darwin')
        const asked: string[] = []
        shim.setShellAsk(async (channel) => {
          asked.push(channel)
          return null
        })
        expect(shim.clipboard.readTextAsync).toBeUndefined()
        expect(asked.filter((channel) => channel === '$shell:clipboard')).toEqual([])
      })
    })
  })

  it('has no notifications, and ignores the shell\'s words, under another owner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const shim = await load()
    expect(shim.Notification.isSupported()).toBe(false)
    // And nobody claims cookrew:// for it.
    expect(shim.app.setAsDefaultProtocolClient('cookrew')).toBe(false)
    const opened = vi.fn()
    shim.app.on('open-url', opened)
    shim.ownerDispatch.send('$shell:open-url', ['cookrew://x'])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(opened).not.toHaveBeenCalled()
  })

  it('maps blocker types to caffeinate flags', async () => {
    const { caffeinateArgs, caffeinateFor } = await load()
    expect(caffeinateArgs('prevent-display-sleep', 42)).toEqual(['-d', '-i', '-w', '42'])
    expect(caffeinateArgs('prevent-app-suspension', 42)).toEqual(['-i', '-w', '42'])
    // Linux has no caffeinate: no spawn that can only fail (the MyGo Linux build's log said so).
    expect(caffeinateFor('darwin')).toBe('/usr/bin/caffeinate')
    expect(caffeinateFor('linux')).toBeNull()
  })
})

describe('cookrewd single-instance lock', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cookrewd-lock-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('takes a free lock the way Electron writes it', async () => {
    const { takeSingletonLock } = await load()
    expect(takeSingletonLock(dir, 4242, 'mac')).toBe(true)
    expect(readlinkSync(path.join(dir, 'SingletonLock'))).toBe('mac-4242')
  })

  it('refuses a lock a live process holds, as the Electron app would', async () => {
    const { takeSingletonLock } = await load()
    symlinkSync(`${hostname()}-${process.pid}`, path.join(dir, 'SingletonLock'))
    expect(takeSingletonLock(dir, process.pid + 100000, hostname())).toBe(false)
  })

  it('reclaims a lock its process left behind, and refuses another host\'s', async () => {
    const { takeSingletonLock } = await load()
    symlinkSync(`${hostname()}-99999999`, path.join(dir, 'SingletonLock'))
    expect(takeSingletonLock(dir, 4243, hostname())).toBe(true)
    rmSync(path.join(dir, 'SingletonLock'))
    symlinkSync('another-mac-1', path.join(dir, 'SingletonLock'))
    expect(takeSingletonLock(dir, 4244, hostname())).toBe(false)
  })
})

describe('cookrewd build', () => {
  it('bundles main behind the guard with no electron import left', async () => {
    const root = path.join(__dirname, '..')
    // Inside the repo: the bundle's external packages resolve from node_modules beside it.
    mkdirSync(path.join(root, 'out'), { recursive: true })
    const outdir = mkdtempSync(path.join(root, 'out', 'cookrewd-test-'))
    try {
      execFileSync(process.execPath, [path.join(root, 'scripts/daemon-build.mjs')], {
        cwd: root,
        stdio: 'pipe',
        env: { ...process.env, COOKREWD_OUTDIR: outdir }
      })
      const bundle = readFileSync(path.join(outdir, 'index.js'), 'utf8')
      expect(bundle).not.toMatch(/from\s*["']electron["']/)
      expect(bundle).not.toMatch(/require\(["']electron["']\)/)
      expect(bundle).toContain('refusing to boot')
      // What a kept turn record was made by is built in, not left for the daemon to look for (src/main/kept-turns.ts).
      expect(bundle).toContain(JSON.stringify(await turnParsersDigest(root)))
      expect(bundle).not.toContain('__COOKREW_TURN_PARSERS__')
      // And what a kept dial was read by (src/main/kept-dials.ts).
      expect(bundle).toContain(JSON.stringify(await turnParsersDigest(root, DIAL_READERS)))
      expect(bundle).not.toContain('__COOKREW_DIAL_READERS__')
      // Behaviour, not text order: started without isolation, the bundle
      // refuses before the main process does anything, and leaves no trace.
      const home = mkdtempSync(path.join(tmpdir(), 'cookrewd-refuse-home-'))
      try {
        let status: number | null = 0
        let stderr = ''
        try {
          execFileSync(process.execPath, [path.join(outdir, 'index.js')], {
            cwd: root,
            stdio: 'pipe',
            env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: home + '/' },
            timeout: 30_000
          })
        } catch (error) {
          const failed = error as { status: number | null; stderr: Buffer }
          status = failed.status
          stderr = String(failed.stderr)
        }
        expect(status).toBe(78)
        expect(stderr).toMatch(/refusing to boot[\s\S]*COOKREWD_USER_DATA/)
        expect(readdirSync(home)).toEqual([])
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    } finally {
      rmSync(outdir, { recursive: true, force: true })
    }
  }, 120_000)
})
