/**
 * THE `electron` MODULE FOR A MAIN PROCESS WITH NO WINDOW (cookrewd, D0).
 *
 * scripts/daemon-build.mjs bundles src/main/index.ts with `electron` aliased
 * here, so the very same main-process code runs as a headless Node daemon and
 * every client (the phone today, a native desktop app next) reaches it over
 * HTTP. Nothing in index.ts changes for this first step. The daemon boots only
 * through entry.ts, which refuses to unless it is isolated (isolation.ts).
 *
 * WHAT IS REAL: paths, version, lifecycle events, the single-instance lock
 * (Electron's own SingletonLock link, so the daemon and the app see each
 * other), opening a URL, keeping the Mac awake (caffeinate), the clipboard.
 * WHAT IS NOT: windows, IPC callers, dialogs, notifications, screen capture
 * and safeStorage. Those answer "absent", and a dialog that asks the person
 * something FAILS rather than answering for them. Every member nobody wrote
 * here is logged once when touched (`missing`), so a boot names what is left.
 */
import { EventEmitter } from 'node:events'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir, hostname, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { PendingPort, PortHub, RelayedPort } from './owner-ports'
import { bundledResources } from './isolation'
import { openDesktop } from './desktop-open'
import { dropWindowsLock, takeWindowsLock, windowsImageOf } from './windows-lock'
/** The bundle's Resources when this daemon runs from inside Cookrew.app (the MyGo app's), else null. */
const packagedResources = bundledResources(fileURLToPath(import.meta.url))
// Electron sets it in node mode too; held here in case a runtime does not.
if (packagedResources !== null && !process.resourcesPath) Object.assign(process, { resourcesPath: packagedResources })


/** What the daemon's launcher said, read once; the variables then leave process.env. */
const launch = {
  userData: process.env.COOKREWD_USER_DATA,
  appRoot: process.env.COOKREWD_APP_ROOT,
  isDaemon: process.env.COOKREWD === '1',
  /** The native shell installs updates (native/core/update): main still looks for them. */
  shellUpdates: process.env.COOKREWD_UPDATES === '1',
  /** The owner is the native (MyGo) app, which serves the shell's services below ($shell:*). */
  nativeShell: process.env.COOKREWD_SHELL === 'native'
}

/**
 * Panes inherit the daemon's environment (pty.ts · sanitizeAgentEnv). An agent
 * there must not get ELECTRON_RUN_AS_NODE (its `npx electron` would be plain
 * Node) or the daemon's own switches, so they go before anything spawns.
 */
for (const key of Object.keys(process.env)) {
  if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('COOKREWD')) delete process.env[key]
}

const reported = new Set<string>()

/** Log a member that was used but has no daemon answer, once per member. */
function missing(name: string): void {
  if (reported.has(name)) return
  reported.add(name)
  console.error(`[cookrewd] electron.${name} is not available in the daemon`)
}

/**
 * Members that callers probe rather than call. Answering them with a function
 * would make `await x` hang for ever (a thenable that never settles) or make a
 * serializer or a test matcher misread the object.
 */
const PROBED = new Set(['then', 'toJSON', 'asymmetricMatch', '$$typeof', 'constructor'])

/** An object that answers its known members and logs any other one touched. */
function loud<T extends object>(name: string, known: T): T {
  return new Proxy(known, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol' || prop in target) return Reflect.get(target, prop, receiver)
      if (PROBED.has(prop)) return undefined
      missing(`${name}.${prop}`)
      return () => undefined
    }
  })
}

/** The repository (or app) root: the first folder above this file with a package.json. */
function findAppRoot(): string {
  if (launch.appRoot) return launch.appRoot
  let dir = path.dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(path.join(dir, 'package.json'))) return dir
    dir = path.dirname(dir)
  }
  return process.cwd()
}

const appRoot = findAppRoot()

let version: string | null = null
function packageVersion(): string {
  if (version !== null) return version
  try {
    version = (JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'
  } catch (error) {
    console.error('[cookrewd] reading the version from package.json failed:', error)
    version = '0.0.0'
  }
  return version
}

/** Where Electron keeps each named path on a Mac, for this app's name. */
function pathFor(name: string): string {
  const home = homedir()
  const support = path.join(home, 'Library', 'Application Support')
  switch (name) {
    case 'home':
      return home
    case 'appData':
      return support
    case 'userData':
      return launch.userData ?? path.join(support, 'cookrew')
    case 'temp':
      return tmpdir()
    case 'logs':
      return path.join(home, 'Library', 'Logs', 'cookrew')
    case 'downloads':
      return path.join(home, 'Downloads')
    case 'desktop':
      return path.join(home, 'Desktop')
    case 'documents':
      return path.join(home, 'Documents')
    case 'exe':
      return process.execPath
    default:
      missing(`app.getPath(${name})`)
      return path.join(support, 'cookrew', name)
  }
}

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Electron's (Chromium's) single-instance lock: `<userData>/SingletonLock`, a
 * symlink to `<host>-<pid>`. Read and written the same way, so a daemon and an
 * Electron app on one userData refuse each other, as two apps do. Windows has a
 * file instead (windows-lock.ts): a person's account there may make no links.
 */
export function takeSingletonLock(userData: string, pid = process.pid, host = hostname()): boolean {
  const lock = path.join(userData, 'SingletonLock')
  try {
    const held = readlinkSync(lock)
    const dash = held.lastIndexOf('-')
    const holderHost = held.slice(0, dash)
    const holderPid = Number(held.slice(dash + 1))
    if (holderPid === pid && holderHost === host) return true
    if (holderHost !== host || (Number.isInteger(holderPid) && processAlive(holderPid))) return false
    unlinkSync(lock) // a lock its process left behind
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[cookrewd] reading the single-instance lock failed; refusing to share it:', error)
      return false
    }
  }
  try {
    mkdirSync(userData, { recursive: true })
    symlinkSync(`${host}-${pid}`, lock)
    process.once('exit', () => {
      try {
        if (readlinkSync(lock) === `${host}-${pid}`) unlinkSync(lock)
      } catch {
        // already gone
      }
    })
    return true
  } catch (error) {
    console.error('[cookrewd] taking the single-instance lock failed:', error)
    return false
  }
}

type QuitEvent = { defaultPrevented: boolean; preventDefault: () => void }
const quitEvent = (): QuitEvent => {
  const event: QuitEvent = {
    defaultPrevented: false,
    preventDefault: () => {
      event.defaultPrevented = true
    }
  }
  return event
}

class DaemonApp extends EventEmitter {
  /**
   * Narrows a named pipe this daemon serves to this user alone (the CLI's pipe on
   * Windows, socket-server.ts · claimPipe): libuv makes it with Windows' default
   * security, and only the native app sets its DACL (core/daemon · NarrowPipe),
   * over $shell:narrow-pipe. Asked at boot, it waits for the line (untilAsked).
   */
  narrowPipe(pipe: string): Promise<void> {
    return untilAsked().then(() => askShell('$shell:narrow-pipe', [{ name: pipe }])).then(() => undefined)
  }

  /**
   * The app's own name, bundle and executable, as it answered (core/shell ·
   * Identity). The daemon's process is the runtime; System Settings lists the
   * bundle's file name, so the desk's "turn it on there" must not say Electron.
   * Real Electron has no such method, and main asks for it defensively.
   */
  shellIdentity(): { name: string; bundle: string; exe: string; packaged: boolean } | null {
    refreshIdentity()
    return shellIdent
  }

  /** Packaged when this bundle runs from inside Cookrew.app (isolation.ts · bundledResources). */
  readonly isPackaged = packagedResources !== null
  /** update-install.ts · shellInstallsUpdates: the shell that launched this daemon installs releases. */
  readonly shellInstallsUpdates = launch.shellUpdates
  /** windows-panes.ts · runsAsDaemon: this process is the daemon, which Electron's app never is. */
  readonly runsAsDaemon = launch.isDaemon
  /**
   * windows-input.ts · windowsHandFor: this daemon's owner is the native app, which
   * answers asks. main cannot read the launch's variables (they leave process.env as
   * this module loads), and the ask itself is wired only after main has loaded.
   */
  readonly nativeShell = launch.nativeShell

  /** One ask of the app's hands, as askShell: refused at once where no app answers. */
  shellAsk(channel: string, args: readonly unknown[]): Promise<unknown> {
    return askShell(channel, args)
  }
  readonly commandLine = { appendSwitch: (): void => undefined, hasSwitch: (): boolean => false, getSwitchValue: (): string => '' }
  readonly dock = undefined
  private readied = false

  whenReady(): Promise<void> {
    return Promise.resolve().then(() => {
      if (this.readied) return
      this.readied = true
      this.emit('ready')
    })
  }
  isReady(): boolean {
    return true
  }
  getPath(name: string): string {
    return pathFor(name)
  }
  getAppPath(): string {
    return appRoot
  }
  getVersion(): string {
    return packageVersion()
  }
  getName(): string {
    return 'Cookrew'
  }
  getLocale(): string {
    return Intl.DateTimeFormat().resolvedOptions().locale
  }
  requestSingleInstanceLock(): boolean {
    const userData = pathFor('userData')
    if (process.platform !== 'win32') return takeSingletonLock(userData)
    const { pid } = process
    if (!takeWindowsLock(userData, { pid, alive: processAlive, imageOf: windowsImageOf, image: path.basename(process.execPath) })) return false
    process.once('exit', () => dropWindowsLock(userData, pid))
    return true
  }
  /**
   * Under the native shell cookrew:// is the app's: its bundle declares the scheme
   * and the app claims it at launch (native/shell_desktop.go), or deliberately does
   * not (a -sandbox trial, the side copy). This process is not the bundle the OS
   * hands links to, so main's claim has nothing to do, and nothing failed.
   * With no native shell nobody claims it: false, as before.
   * Electron's signature, so main's calls (index.ts) and the tests type-check.
   */
  setAsDefaultProtocolClient(_protocol?: string, _path?: string, _args?: string[]): boolean {
    return launch.nativeShell
  }
  setLoginItemSettings(): void {
    missing('app.setLoginItemSettings')
  }
  getLoginItemSettings(): { openAtLogin: boolean } {
    return { openAtLogin: false }
  }
  focus(): void {
    if (launch.nativeShell) toShell('focus')
  }
  /** Electron's order: before-quit (may be prevented), will-quit (may be prevented), quit, exit. */
  quit(): void {
    const before = quitEvent()
    this.emit('before-quit', before)
    if (before.defaultPrevented) return
    const will = quitEvent()
    this.emit('will-quit', will)
    if (will.defaultPrevented) return
    this.emit('quit', {}, 0)
    process.exit(0)
  }
  /** As Electron's app.exit: no quit events, the process just ends. */
  exit(code = 0): void {
    process.exit(code)
  }
  /** The native shell opens the app again once this daemon has exited (main quits after). */
  relaunch(): void {
    if (launch.nativeShell) toShell('relaunch')
    else missing('app.relaunch (the launcher restarts the daemon)')
  }
}

export const app = loud('app', new DaemonApp())



/** A daemon quits as Electron's app does on a signal: the quit events run, then the process ends. */
if (launch.isDaemon) {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => app.quit())
}

/**
 * THE OWNER'S WINDOW, held by the owner's app across the owner link
 * (owner-link.ts). Only the window main builds with the app's own preload
 * (index.ts · createWindow) is it: its webContents.send goes to the owner, and
 * the page it loads is the owner page. Any other window (a capture host, a boot
 * failure screen) is inert, as before.
 */
/** Hands the owner one event; false when it was not sent. Essential events are never dropped for backlog. */
type OwnerSink = (channel: string, args: readonly unknown[], essential?: boolean) => boolean | void
let ownerSink: OwnerSink | null = null
let ownerContents: object | null = null
/** The owner window and its webContents as emitters, for the real window's lifecycle events. */
let ownerWindowEmitter: EventEmitter | null = null
/** The owner window as main holds it: what getAllWindows lists. */
let ownerWindow: BrowserWindow | null = null
/** Whether the owner window has the focus: a window opens focused, then its app says (focus/blur). */
let ownerFocused = true
let ownerContentsEmitter: EventEmitter | null = null
let ownerPage: string | null = null

/** MessagePorts handed to the owner window, relayed across the owner link (owner-ports.ts). */
const portHub = new PortHub(() => (ownerSink === null ? null : (channel, args, essential) => ownerSink?.(channel, args, essential) !== false))

/** Window events sent before the owner connected, handed over when it does (bounded). */
const EARLY_EVENTS_MAX = 1000
let earlyEvents: { channel: string; args: readonly unknown[] }[] = []
let earlyDropped = 0
let ownerHasConnected = false

/** The native shell's services (Notification, Tray, focus, relaunch): `$shell:<name>` events to the owner. */
const toShell = (name: string, ...args: unknown[]): void => toOwner(`$shell:${name}`, args)

/** The daemon's own asks (owner-link.ts · ask), wired by entry.ts: what only the app's hands can do. */
type ShellAsk = (channel: string, args: readonly unknown[], timeoutMs?: number) => Promise<unknown>

/**
 * Kept on globalThis, not in a module variable: the bundle can hold two copies
 * of this module — main imports `electron` (aliased here) while entry.ts
 * imports this file — and the asks then went to one copy while main's calls
 * read the other, so every ask from main said "the app is not there".
 */
const askSlot = globalThis as unknown as { __cookrewShellAsk?: ShellAsk | null }

/** setShellAsk makes the app's hands reachable: a screen frame, its window's picture, a question. */
export function setShellAsk(fn: ShellAsk | null): void {
  askSlot.__cookrewShellAsk = fn
  // The secrets key is warmed now rather than at the first write: main's
  // sealing calls are synchronous, and one that arrives before the ask's answer
  // would be refused (a secret the owner meant to keep, dropped once).
  if (fn !== null) {
    // A new link is a new chance: a keychain locked last time may be open now.
    secretsRefusedAt = null
    refreshSecretsKey()
    // Who the app is, before main first asks (remoteBuild's name for Settings).
    refreshIdentity()
    // And whether it can ask for a finger, before the lock screen first reads
    // the account's status (canPromptTouchID is synchronous to main).
    refreshTouchId()
    // And the two grants remote control stands on, before a card first reads
    // them: an unanswered cache read as "not granted" told a Mac that records
    // fine to restart.
    void refreshScreenGrant()
    void refreshAxGrant()
  }
}

/**
 * askShell is one ask, refused at once where nothing can answer it: no link,
 * or an owner that is not the native shell (the Electron shell of the move
 * draws its own screens and never answers an ask, so waiting on one would
 * stall a cast for the whole timeout).
 */
/** The app's own identity, asked once at connect (core/shell · Identity). */
let shellIdent: { name: string; bundle: string; exe: string; packaged: boolean } | null = null
let identAsking = false

const refreshIdentity = (): void => {
  if (!launch.nativeShell || identAsking || shellIdent !== null) return
  identAsking = true
  void askShell('$shell:identity', [])
    .then((answer) => {
      const a = answer as { name?: unknown; bundle?: unknown; exe?: unknown; packaged?: unknown } | null
      if (typeof a?.name !== 'string' || a.name === '') return
      shellIdent = {
        name: a.name,
        bundle: typeof a.bundle === 'string' ? a.bundle : '',
        exe: typeof a.exe === 'string' ? a.exe : '',
        packaged: a.packaged === true
      }
    })
    .catch(() => undefined)
    .finally(() => {
      identAsking = false
    })
}

/** Once entry.ts has wired the app's asks (setShellAsk), 30 s at most: an ask made at boot waits for its line. */
const untilAsked = async (): Promise<void> => {
  for (const until = Date.now() + 30_000; (askSlot.__cookrewShellAsk ?? null) === null; ) {
    if (!launch.nativeShell || Date.now() > until) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const askShell = (channel: string, args: readonly unknown[], timeoutMs?: number): Promise<unknown> => {
  if (!launch.nativeShell) return Promise.reject(new Error(`${channel}: this owner answers no asks`))
  const ask = askSlot.__cookrewShellAsk ?? null
  if (ask === null) return Promise.reject(new Error(`${channel}: the app is not there to answer`))
  return timeoutMs === undefined ? ask(channel, args) : ask(channel, args, timeoutMs)
}

/**
 * A PICTURE THE APP TOOK, as main's code reads Electron's NativeImage: its
 * bytes, size and emptiness. It is already the format the app gave (a screen
 * frame is JPEG, a window's picture PNG), so toJPEG/toPNG hand those bytes
 * back rather than re-encoding what this process cannot decode.
 */
interface ShellImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toJPEG(quality?: number): Buffer
  toPNG(): Buffer
  toDataURL(): string
}

const imageOf = (bytes: unknown, width: number, height: number): ShellImage => {
  const data = bytes instanceof Uint8Array ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Buffer.alloc(0)
  return {
    isEmpty: (): boolean => data.length === 0,
    getSize: () => ({ width, height }),
    toJPEG: (): Buffer => data,
    toPNG: (): Buffer => data,
    toDataURL: (): string => `data:image/png;base64,${data.toString('base64')}`
  }
}

function toOwner(channel: string, args: readonly unknown[]): void {
  if (ownerSink !== null) {
    ownerSink(channel, args)
    return
  }
  if (ownerHasConnected) return // the owner left: nobody to tell
  if (earlyEvents.length < EARLY_EVENTS_MAX) earlyEvents = [...earlyEvents, { channel, args }]
  else earlyDropped += 1
}

/**
 * Boot is done when the owner window has loaded its page: main registers every
 * IPC handler (registerIpc) before it creates the window (index.ts · whenReady).
 */
let markOwnerReady: () => void = () => undefined
const ownerReady = new Promise<void>((resolve) => {
  markOwnerReady = resolve
})
let ownerIsReady = false
const ownerLoaded = (page: string): void => {
  ownerPage = page
  ownerIsReady = true
  markOwnerReady()
}

const isOwnerWindowOptions = (options: unknown): boolean => {
  const preload = (options as { webPreferences?: { preload?: unknown } } | undefined)?.webPreferences?.preload
  return typeof preload === 'string' && /[\\/]preload[\\/]index\.c?js$/.test(preload)
}

export class BrowserWindow extends EventEmitter {
  /**
   * The owner window, once main has built it: the daemon's only window. A
   * broadcast over every window (index.ts · the skin bus's skin:changed)
   * reaches the owner across the link, as mainWindow's sends do.
   */
  static getAllWindows(): BrowserWindow[] {
    return ownerWindow === null ? [] : [ownerWindow]
  }
  static getFocusedWindow(): null {
    return null
  }
  readonly webContents: EventEmitter & {
    send: (channel: string, ...args: unknown[]) => void
    isDestroyed: () => boolean
    /** The window's picture, taken by the app (core/shell · Window). */
    capturePage: (rect?: { x: number; y: number; width: number; height: number }, maxWidth?: number) => Promise<ShellImage>
    /** The same, fitted by the app to maxWidth (index.ts · WorkspaceShots). */
    capturePageScaled: (rect?: { x: number; y: number; width: number; height: number }, maxWidth?: number) => Promise<ShellImage>
  }
  private readonly owner: boolean
  constructor(options?: unknown) {
    super()
    this.owner = isOwnerWindowOptions(options) && ownerContents === null
    const contents = Object.assign(new EventEmitter(), {
      /** Electron numbers webContents from 1; the owner window is the daemon's only one. */
      id: this.owner ? 1 : 0,
      send: (channel: string, ...args: unknown[]): void => {
        if (this.owner) toOwner(channel, args)
      },
      isDestroyed: (): boolean => !this.owner,
      /** Ports handed to the owner window cross as relayed ports (owner-ports.ts). */
      postMessage: (channel: string, message: unknown, transfer?: readonly unknown[]): void => {
        if (!this.owner) return missing(`webContents.postMessage(${channel}) on a window that is not the owner's`)
        portHub.handOver(channel, message, transfer ?? [])
      },
      /** The window's picture, taken by the app (core/shell · Window): the wall's pictures, the phone's shot. */
      capturePage: async (rect?: { x: number; y: number; width: number; height: number }, maxWidth?: number): Promise<ShellImage> => {
        const asked = async (area: unknown, width: unknown): Promise<ShellImage> => {
          const answer = (await askShell('$shell:capture', [{ op: 'window', rect: area, maxWidth: width }])) as {
            jpeg?: unknown
            png?: unknown
            width?: unknown
            height?: unknown
          } | null
          // JPEG when a width was asked for (a shot for the wall), PNG otherwise.
          const bytes = answer?.jpeg instanceof Uint8Array ? answer.jpeg : answer?.png
          return imageOf(bytes, Number(answer?.width) || 0, Number(answer?.height) || 0)
        }
        if (!this.owner) return Promise.reject(new Error('cookrewd cannot see a window that is not the owner window'))
        return asked(rect ?? null, maxWidth ?? null)
      },
      /**
       * The same, for a caller that knows the picture must be shrunk and this
       * process cannot do it (index.ts · WorkspaceShots): the app fits it and
       * answers a JPEG.
       */
      capturePageScaled: async (rect?: { x: number; y: number; width: number; height: number }, maxWidth?: number): Promise<ShellImage> => {
        const answer = (await askShell('$shell:capture', [{ op: 'window', rect: rect ?? null, maxWidth: maxWidth ?? null }])) as {
          jpeg?: unknown
          width?: unknown
          height?: unknown
        } | null
        return imageOf(answer?.jpeg, Number(answer?.width) || 0, Number(answer?.height) || 0)
      }
    })
    this.webContents = loud('webContents', contents)
    if (this.owner) {
      ownerContents = this.webContents
      ownerWindowEmitter = this
      ownerContentsEmitter = contents
    }
    else missing('BrowserWindow (a window other than the owner window was asked for)')
    const window = loud('BrowserWindow', this)
    if (this.owner) ownerWindow = window
    return window
  }
  isDestroyed(): boolean {
    return !this.owner
  }
  isMinimized(): boolean {
    return false
  }
  isVisible(): boolean {
    return this.owner
  }
  /**
   * The owner window's focus as its app last told it ('focus'/'blur' window
   * events). The notifier stays quiet while it is focused (notifier.ts), so a
   * window that was always "focused" never let a notification out.
   */
  isFocused(): boolean {
    return this.owner && ownerSink !== null && ownerFocused
  }
  show(): void {
    if (this.owner && launch.nativeShell) toShell('focus')
  }
  focus(): void {
    if (this.owner && launch.nativeShell) toShell('focus')
  }
  restore(): void {}
  loadURL(url: string): Promise<void> {
    if (this.owner) ownerLoaded(url)
    return Promise.resolve()
  }
  loadFile(file: string): Promise<void> {
    if (this.owner) ownerLoaded(pathToFileURL(path.resolve(file)).href)
    return Promise.resolve()
  }
}

/** Handlers are kept: the owner link calls them as the owner window would have. */
const handlers = new Map<string, (...args: unknown[]) => unknown>()
export const ipcMain = loud('ipcMain', Object.assign(new EventEmitter(), {
  handle(channel: string, handler: (...args: unknown[]) => unknown): void {
    handlers.set(channel, handler)
  },
  removeHandler(channel: string): void {
    handlers.delete(channel)
  }
}))

/**
 * The event Electron would have built for a call from the owner window's top
 * frame: the owner checks (owner-grant.ts · isOwnerSender, isOwnerPage) hold
 * for it, and for nothing else, because only the owner link makes one.
 */
function ownerEvent(): { sender: object; senderFrame: { parent: null; url: string }; ports: never[] } {
  if (ownerContents === null || ownerPage === null) throw new Error('the owner window is not up yet')
  return { sender: ownerContents, senderFrame: { parent: null, url: ownerPage }, ports: [] }
}

const BOOT_WAIT_MS = 30_000

/** The meta request for the channel list; `$` keeps it apart from every IPC channel (they are `area:verb`). */
export const OWNER_CHANNELS = '$channels'

/** Channels main answers (ipcMain.handle) and listens on (ipcMain.on), once boot is done. */
function ownerChannels(): { handle: string[]; on: string[] } {
  const on = ipcMain.eventNames().filter((name): name is string => typeof name === 'string' && ipcMain.listenerCount(name) > 0)
  return { handle: [...handlers.keys()].sort(), on: on.sort() }
}

/** Boot done, or a refusal after BOOT_WAIT_MS. One promise for every waiter: no polling. */
function booted(): Promise<void> {
  if (ownerIsReady) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the owner window was not up within ${BOOT_WAIT_MS} ms`)), BOOT_WAIT_MS)
    void ownerReady.then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** What the owner link calls: main's own handlers, with the owner's event. */
export const ownerDispatch = {
  async invoke(channel: string, args: readonly unknown[]): Promise<unknown> {
    await booted()
    // The one request that is not main's own: which channels main serves, so
    // the owner's app can register a forwarder for each (shell/index.ts).
    if (channel === OWNER_CHANNELS) return ownerChannels()
    const handler = handlers.get(channel)
    if (handler === undefined) throw new Error(`no handler for ${channel}`)
    return handler(ownerEvent(), ...args)
  },
  window(target: 'window' | 'contents', name: string, args: readonly unknown[]): void {
    ownerWindowEvent(target, name, args)
  },
  /** As ipcRenderer.send: fire and forget, delivered once boot is done. */
  send(channel: string, args: readonly unknown[]): void {
    // The owner's end of a relayed port talking back (owner-ports.ts), not an IPC channel.
    if (portHub.fromOwner(channel, args)) return
    const deliver = (): void => {
      // The native shell's own words (notifications, the tray, links, power), not an IPC channel either.
      if (fromShell(channel, args)) return
      ipcMain.emit(channel, ownerEvent(), ...args)
    }
    if (ownerIsReady) deliver()
    else booted().then(deliver, (error: unknown) => console.error(`[cookrewd] owner send ${channel} dropped: ${String(error)}`))
  }
}

/**
 * The real window's lifecycle events the owner's app may tell (shell/bridge.ts
 * · FORWARDED_*): main's own listeners on its owner window run for them. Any
 * other name is refused, so the link cannot fake an input or a navigation the
 * window did not make.
 */
const WINDOW_EVENTS: Readonly<Record<'window' | 'contents', ReadonlySet<string>>> = {
  window: new Set(['focus', 'blur', 'show', 'hide', 'minimize', 'restore', 'closed']),
  contents: new Set(['did-finish-load', 'dom-ready', 'did-start-navigation', 'render-process-gone', 'destroyed'])
}

function ownerWindowEvent(target: 'window' | 'contents', name: string, args: readonly unknown[]): void {
  if (!WINDOW_EVENTS[target].has(name)) {
    console.error(`[cookrewd] the owner link may not emit ${target} ${name}; refused`)
    return
  }
  if (target === 'window' && (name === 'focus' || name === 'blur')) ownerFocused = name === 'focus'
  const emitter = target === 'window' ? ownerWindowEmitter : ownerContentsEmitter
  emitter?.emit(name, ...args)
}

/** The owner's app connected (a sink for its window's events) or left (null). */
export function connectOwner(sink: OwnerSink | null): void {
  ownerSink = sink
  if (sink === null) {
    portHub.closeAll()
    return
  }
  ownerHasConnected = true
  const held = earlyEvents
  earlyEvents = []
  for (const event of held) sink(event.channel, event.args)
  if (earlyDropped > 0) console.error(`[cookrewd] ${earlyDropped} window event(s) from before the owner connected were dropped`)
  earlyDropped = 0
}

/** The IPC channels main registered: what D0's HTTP inventory must cover. */
export const daemonIpcChannels = (): readonly string[] => [...handlers.keys()]

/**
 * Nobody is at a daemon's screen. A file picker is cancelled; a question is
 * REFUSED, never answered for the person (a "turn on remote control?" box
 * answered 0 could mean yes).
 */
/** A question waits for a person, not for a frame: the link's 10 s default answered "no" for them. */
const DIALOG_ASK_MS = 10 * 60_000

export const dialog = loud('dialog', {
  showOpenDialog: (): Promise<{ canceled: true; filePaths: string[] }> => Promise.resolve({ canceled: true, filePaths: [] }),
  showSaveDialog: (): Promise<{ canceled: true; filePath: undefined }> => Promise.resolve({ canceled: true, filePath: undefined }),
  /**
   * A question only a person can answer is put to them by the app (core/shell ·
   * Message): the restart that stops agents, a payment over its limit. The
   * window argument Electron takes is optional here; a daemon has one window.
   */
  showMessageBox: async (...asked: unknown[]): Promise<{ response: number; checkboxChecked: boolean }> => {
    const options = (asked.length > 1 ? asked[1] : asked[0]) as
      | { type?: unknown; title?: unknown; message?: unknown; detail?: unknown; buttons?: unknown; defaultId?: unknown; cancelId?: unknown }
      | undefined
    if (!launch.nativeShell) throw new Error('cookrewd has no screen to ask on')
    const buttons = Array.isArray(options?.buttons) ? options.buttons.filter((b): b is string => typeof b === 'string') : []
    const answer = (await askShell('$shell:dialog', [
      {
        op: 'message',
        type: typeof options?.type === 'string' ? options.type : '',
        title: typeof options?.title === 'string' ? options.title : '',
        text: typeof options?.message === 'string' ? options.message : '',
        detail: typeof options?.detail === 'string' ? options.detail : '',
        buttons,
        defaultId: typeof options?.defaultId === 'number' ? options.defaultId : 0,
        cancelId: typeof options?.cancelId === 'number' ? options.cancelId : -1
      }
    ], DIALOG_ASK_MS)) as { response?: unknown } | null
    const response = Number(answer?.response)
    return { response: Number.isFinite(response) ? response : -1, checkboxChecked: false }
  },
  showErrorBox: (title: string, content: string): void => console.error(`[cookrewd] ${title}: ${content}`)
})

/** A menu template's item, as main builds the tray's (remote-tray.ts). */
interface TemplateItem {
  readonly label?: string
  readonly enabled?: boolean
  readonly type?: string
  readonly click?: () => void
}

/** A context menu keeps its template: the tray hands its words to the shell and runs its clicks. */
export const Menu = loud('Menu', {
  setApplicationMenu: (): void => undefined,
  buildFromTemplate: (template: readonly TemplateItem[]): unknown => loud('Menu.instance', { template: [...template] })
})

/** The one menu bar item main keeps (remote-tray.ts): the latest Tray made, until destroyed. */
let shownTray: Tray | null = null

/**
 * THE MENU BAR ITEM, DRAWN BY THE NATIVE SHELL. Its title, tooltip and rows
 * cross the owner link as `$shell:tray` (null when it goes); a row chosen
 * there comes back as `$shell:tray-click` with its index, and runs here.
 */
export class Tray {
  title = ''
  tooltip = ''
  items: readonly TemplateItem[] = []
  constructor() {
    if (!launch.nativeShell) missing('Tray')
    // Main holds the proxy, and calls its methods with it as this.
    const tray = loud('Tray', this)
    shownTray = tray
    return tray
  }
  setToolTip(tooltip: string): void {
    this.tooltip = String(tooltip)
    this.push()
  }
  setTitle(title: string): void {
    this.title = String(title)
    this.push()
  }
  setContextMenu(menu: unknown): void {
    const template = (menu as { template?: unknown } | null)?.template
    this.items = Array.isArray(template) ? (template as TemplateItem[]) : []
    this.push()
  }
  destroy(): void {
    if (shownTray !== this) return
    shownTray = null
    if (launch.nativeShell) toShell('tray', null)
  }
  private push(): void {
    if (!launch.nativeShell || shownTray !== this) return
    toShell('tray', {
      title: this.title,
      tooltip: this.tooltip,
      items: this.items.map((item) => ({
        label: typeof item.label === 'string' ? item.label : '',
        separator: item.type === 'separator',
        enabled: item.enabled !== false && typeof item.click === 'function'
      }))
    })
  }
}

/** Notifications shown and not yet answered, by id: a click or a refusal from the shell finds its own. */
const shownNotes = new Map<string, Notification>()
const NOTES_KEPT = 200
let noteSeq = 0

/**
 * A DESKTOP NOTIFICATION, SHOWN BY THE NATIVE SHELL (`$shell:notify`). Its
 * click and a refusal come back by id (`$shell:notification`) as Electron's
 * 'click' and 'failed'. With no native shell there is none (isSupported).
 */
export class Notification extends EventEmitter {
  static isSupported(): boolean {
    return launch.nativeShell
  }
  readonly id = `cookrewd-${process.pid}-${++noteSeq}`
  private readonly options: { title?: unknown; body?: unknown; silent?: unknown }
  constructor(options?: { title?: unknown; body?: unknown; silent?: unknown }) {
    super()
    this.options = options ?? {}
  }
  show(): void {
    if (!launch.nativeShell) return missing('Notification.show')
    shownNotes.set(this.id, this)
    if (shownNotes.size > NOTES_KEPT) shownNotes.delete(shownNotes.keys().next().value as string)
    const text = (value: unknown): string => (typeof value === 'string' ? value : '')
    toShell('notify', { id: this.id, title: text(this.options.title), body: text(this.options.body), silent: this.options.silent === true })
  }
  close(): void {
    shownNotes.delete(this.id)
    if (launch.nativeShell) toShell('notify-close', this.id)
  }
}

export const powerMonitor = loud('powerMonitor', Object.assign(new EventEmitter(), { getSystemIdleTime: (): number => 0, isOnBatteryPower: (): boolean => false }))

/** What the native shell may say about the system (`$shell:power`): Electron's powerMonitor events. */
const POWER_EVENTS: ReadonlySet<string> = new Set(['suspend', 'resume', 'lock-screen', 'unlock-screen'])

/**
 * THE NATIVE SHELL'S WORDS TO MAIN. Only the owner link carries `$shell:*`
 * (no page reaches it): a notification clicked or refused, a menu bar row
 * chosen, a cookrew:// link or a second launch, the system sleeping or
 * locking. Each runs as Electron would have emitted it. False: not one.
 */
function fromShell(channel: string, args: readonly unknown[]): boolean {
  if (!channel.startsWith('$shell:')) return false
  if (!launch.nativeShell) return true
  const name = channel.slice('$shell:'.length)
  switch (name) {
    case 'notification': {
      const [id, kind, why] = args
      const note = typeof id === 'string' ? shownNotes.get(id) : undefined
      if (note === undefined || (kind !== 'click' && kind !== 'failed' && kind !== 'close')) break
      if (kind !== 'click') shownNotes.delete(note.id)
      note.emit(kind, {}, typeof why === 'string' ? why : '')
      break
    }
    case 'tray-click': {
      const item = typeof args[0] === 'number' ? shownTray?.items[args[0]] : undefined
      if (item && item.enabled !== false && typeof item.click === 'function') item.click()
      break
    }
    case 'open-url':
      if (typeof args[0] === 'string') app.emit('open-url', quitEvent(), args[0])
      break
    case 'second-instance':
      if (Array.isArray(args[0])) app.emit('second-instance', quitEvent(), args[0].filter((a): a is string => typeof a === 'string'), process.cwd())
      break
    case 'power':
      if (typeof args[0] === 'string' && POWER_EVENTS.has(args[0])) powerMonitor.emit(args[0])
      break
    default:
      console.error(`[cookrewd] the shell said ${channel}, which nothing hears`)
  }
  return true
}

/** caffeinate's flags for each of Electron's blocker types; bound to this process's life (-w). */
export const caffeinateArgs = (type: string, pid: number): string[] =>
  type === 'prevent-display-sleep' ? ['-d', '-i', '-w', String(pid)] : ['-i', '-w', String(pid)]

/**
 * What holds the machine awake for a blocker: the Mac's caffeinate. Elsewhere nothing
 * here: Linux has no caffeinate (its inhibitors are a desktop session's D-Bus, which a
 * sandbox VM under Xvfb has none of), so a blocker there is an id and no process.
 */
export const caffeinateFor = (platform: NodeJS.Platform): string | null => (platform === 'darwin' ? '/usr/bin/caffeinate' : null)

/**
 * WINDOWS HAS NO `open` AND NO caffeinate. There the app opens and keeps awake
 * for the daemon, with the system's own calls (native/shell_open.go: ShellExecute
 * and power requests through MyGo); the Mac's daemon runs its programs as before.
 */
const throughTheApp = (): boolean => process.platform === 'win32'

const blockers = new Map<number, ChildProcess>()
/** The ids the app holds a request for (Windows): started until stopped. */
const appBlockers = new Set<number>()
let nextBlocker = 1
export const powerSaveBlocker = {
  start(type: string): number {
    const id = nextBlocker++
    if (throughTheApp()) {
      if (!launch.nativeShell) {
        missing('powerSaveBlocker.start')
        return id
      }
      appBlockers.add(id)
      toShell('keep-awake', { id, display: type === 'prevent-display-sleep', on: true })
      return id
    }
    const caffeinate = caffeinateFor(process.platform)
    if (caffeinate === null) return id
    const child = spawn(caffeinate, caffeinateArgs(type, process.pid), { stdio: 'ignore' })
    child.on('error', (error) => console.error('[cookrewd] caffeinate failed:', error))
    child.on('exit', () => blockers.delete(id))
    blockers.set(id, child)
    return id
  },
  stop(id: number): void {
    if (appBlockers.delete(id)) {
      toShell('keep-awake', { id, on: false })
      return
    }
    blockers.get(id)?.kill()
    blockers.delete(id)
  },
  isStarted(id: number): boolean {
    if (appBlockers.has(id)) return true
    const child = blockers.get(id)
    return child !== undefined && child.exitCode === null && child.signalCode === null
  }
}

/**
 * THE KEY IN THE APP'S KEYCHAIN (core/shell · Seal/Unseal, native/shell_secrets.go):
 * Electron's safeStorage kept one, under an item whose ACL named the Electron
 * binary. The app keeps this one now — 32 bytes in a login-keychain item of its
 * own, AES-GCM — and the daemon asks it. A build whose keychain is refused (a
 * sandbox with no keychain, an ad hoc copy) says so and stays put, as before.
 *
 * Values sealed by the Electron build open with another key: the installed app
 * seals them again with its own at launch (native/secrets_legacy.go); one it
 * cannot prove is refused with words ("stored by an older Cookrew"), and
 * secrets-store says what to do about it (secrets-store.ts).
 */
/**
 * The key is the app's (it makes it in the login keychain on first use), and it
 * crosses as an ask; the sealing itself is here because main's calls are
 * synchronous (secrets-store writes while it holds the file) and an ask is not.
 * The format is the app's exactly — AES-GCM, base64 of nonce‖ciphertext
 * (native/shell_secrets.go), so a value either side seals the other opens.
 */
let secretsKey: Buffer | null = null
let secretsAsking = false
/**
 * When the app last refused the key (a denied or locked keychain) or did not
 * answer in time (its keychain prompt still up): asked again SECRETS_RETRY_MS
 * later, or at once when it connects again. setShellAsk runs once a daemon, so
 * a refusal that stuck would refuse every seal until a restart. The app keeps
 * its own answer, so asking again never raises a second prompt. "Not there to
 * answer" is no refusal at all: boot's secrets.migrate asks before the link is
 * up, and that once made every later seal refuse (12-03).
 */
export const SECRETS_RETRY_MS = 30_000
let secretsRefusedAt: number | null = null
let secretsSaid = ''

const refreshSecretsKey = (): void => {
  if (!launch.nativeShell || secretsAsking || secretsKey !== null) return
  if (secretsRefusedAt !== null && Date.now() - secretsRefusedAt < SECRETS_RETRY_MS) return
  if (askSlot.__cookrewShellAsk == null) return
  secretsAsking = true
  void askShell('$shell:secrets', [{ op: 'key' }])
    .then((answer) => {
      const raw = (answer as { key?: unknown } | null)?.key
      const key = typeof raw === 'string' ? Buffer.from(raw, 'base64') : null
      if (key === null || key.length !== 32) throw new Error('the app answered no 32-byte key')
      secretsKey = key
      secretsRefusedAt = null
    })
    .catch((error: unknown) => {
      secretsRefusedAt = Date.now()
      const why = String(error)
      // Said once per reason: the scrub reads every few seconds.
      if (why !== secretsSaid) console.error(`[cookrewd] the app has no secrets key: ${why}`)
      secretsSaid = why
    })
    .finally(() => {
      secretsAsking = false
    })
}

export const safeStorage = loud('safeStorage', {
  /** True once the app's key is here: a build whose keychain refused it says false, as before. */
  isEncryptionAvailable: (): boolean => {
    if (!launch.nativeShell) return false
    refreshSecretsKey()
    return secretsKey !== null
  },
  encryptString: (plain: string): Buffer => {
    refreshSecretsKey()
    const key = secretsKey
    if (key === null) throw new Error(launch.nativeShell ? 'the app has not given its key yet' : 'safeStorage is not available in the daemon')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, body, cipher.getAuthTag()])
  },
  decryptString: (box: Buffer): string => {
    refreshSecretsKey()
    if (secretsKey === null) throw new Error(launch.nativeShell ? 'this value was sealed by another Cookrew, or the keychain refused it' : 'safeStorage is not available in the daemon')
    if (box.length < 12 + 16) throw new Error('this value was not sealed by Cookrew')
    try {
      const decipher = createDecipheriv('aes-256-gcm', secretsKey, box.subarray(0, 12))
      decipher.setAuthTag(box.subarray(box.length - 16))
      return Buffer.concat([decipher.update(box.subarray(12, box.length - 16)), decipher.final()]).toString('utf8')
    } catch {
      throw new Error('this value was sealed with another key: stored by an older Cookrew, or another account’s')
    }
  }
})

/** Windows: the app opens it (`$shell:open`, answered once the system has), rejected as Electron's shell rejects. */
const openByApp = (op: 'external' | 'path' | 'reveal', target: string): Promise<void> =>
  askShell('$shell:open', [{ op, target }]).then(() => undefined)

export const shell = loud('shell', {
  openExternal: (url: string): Promise<void> => (throughTheApp() ? openByApp('external', url) : openDesktop(process.platform, 'external', url)),
  /** Electron answers an error string, empty on success. */
  openPath: (target: string): Promise<string> =>
    (throughTheApp() ? openByApp('path', target) : openDesktop(process.platform, 'path', target)).then(() => '', (error: Error) => error.message),
  showItemInFolder: (target: string): void => {
    if (throughTheApp()) {
      openByApp('reveal', target).catch((error) => console.error('[cookrewd] showing the item failed:', error))
      return
    }
    openDesktop(process.platform, 'reveal', target).catch((error) => console.error('[cookrewd] could not reveal the item:', error))
  }
})

const CLIPBOARD_TIMEOUT_MS = 2_000

/**
 * THE CLIPBOARD UNDER THE MYGO APP ON WINDOWS (W3, native/WINDOWS-W3.md):
 * Windows has no pbcopy or pbpaste, so the app's hands do it ($shell:clipboard:
 * MyGo's clipboard, CF_UNICODETEXT, native/deskclip). An ask is not
 * synchronous, so what reads the machine's clipboard asks readTextAsync
 * (use-source-electron.ts · readMachineClipboard), and readText says it cannot;
 * a write is sent and not waited for, as Electron's writeText returns nothing.
 * Elsewhere readTextAsync is absent and the daemon reads its own, as before.
 */
const appClipboard = launch.nativeShell && process.platform === 'win32'

const readClipboardOfTheApp = async (): Promise<string> => {
  try {
    const answer = (await askShell('$shell:clipboard', [{ op: 'read' }])) as { text?: unknown } | null
    return typeof answer?.text === 'string' ? answer.text : ''
  } catch (error) {
    console.error('[cookrewd] the app could not read the clipboard:', error)
    return ''
  }
}

export const clipboard = loud('clipboard', {
  /** Not Electron's: the clipboard's text asked of the app, where only the app can read it (Windows). */
  readTextAsync: appClipboard ? readClipboardOfTheApp : undefined,
  readText: (): string => {
    if (appClipboard) {
      missing('clipboard.readText on Windows (clipboard.readTextAsync asks the app)')
      return ''
    }
    try {
      return execFileSync('/usr/bin/pbpaste', { encoding: 'utf8', timeout: CLIPBOARD_TIMEOUT_MS })
    } catch (error) {
      console.error('[cookrewd] pbpaste failed:', error)
      return ''
    }
  },
  writeText: (text: string): void => {
    if (appClipboard) {
      askShell('$shell:clipboard', [{ op: 'write', text: String(text) }]).catch((error) => console.error('[cookrewd] the app could not write the clipboard:', error))
      return
    }
    try {
      execFileSync('/usr/bin/pbcopy', { input: text, timeout: CLIPBOARD_TIMEOUT_MS })
    } catch (error) {
      console.error('[cookrewd] pbcopy failed:', error)
    }
  }
})

/** The screen and accessibility grants, as the app last answered (5 s). */
const GRANT_TTL_MS = 5_000
let axStatus: boolean | null = null
let axAt = 0
let axAsking = false
let axPromptAsking = false
let grantStatus: string | null = null
let grantAt = 0
let grantAsking = false

/** Whether the app can ask for a finger (core/shell · TouchIDAvailable), as it last answered. */
let touchIdAvailable = false
let touchIdAt = 0
let touchIdAsking = false
/** The sheet waits for a person (shell_touchid.go · touchIDLimit, 90 s); the ask a little longer. */
const TOUCH_ID_ASK_MS = 100_000

/** One ask of the screen grant in flight at a time; resolves when the cache holds its answer (or the app gave none). */
let screenGrantAsk: Promise<void> | null = null
function refreshScreenGrant(): Promise<void> {
  if (!launch.nativeShell) return Promise.resolve()
  if (screenGrantAsk !== null) return screenGrantAsk
  grantAsking = true
  const asking = askShell('$shell:grant', [{ name: 'screen' }])
    .then((answer) => {
      const status = (answer as { status?: unknown } | null)?.status
      grantStatus = typeof status === 'string' ? status : 'unknown'
      grantAt = Date.now()
    })
    .catch(() => undefined)
    .finally(() => {
      grantAsking = false
      if (screenGrantAsk === asking) screenGrantAsk = null
    })
  screenGrantAsk = asking
  return asking
}

/** The same for Accessibility's status read (never the prompt). */
let axGrantAsk: Promise<void> | null = null
function refreshAxGrant(): Promise<void> {
  if (!launch.nativeShell) return Promise.resolve()
  if (axGrantAsk !== null) return axGrantAsk
  axAsking = true
  const asking = askShell('$shell:grant', [{ name: 'accessibility' }])
    .then((answer) => {
      axStatus = (answer as { status?: unknown } | null)?.status === 'granted'
      axAt = Date.now()
    })
    .catch(() => undefined)
    .finally(() => {
      axAsking = false
      if (axGrantAsk === asking) axGrantAsk = null
    })
  axGrantAsk = asking
  return asking
}

/** How long a caller waits on the app for the grants before going on with what the cache holds. */
const GRANT_SETTLE_MS = 2_500

function refreshTouchId(): void {
  if (!launch.nativeShell || touchIdAsking) return
  touchIdAsking = true
  void askShell('$shell:touchid', [{ op: 'available' }])
    .then((answer) => {
      touchIdAvailable = (answer as { available?: unknown } | null)?.available === true
      touchIdAt = Date.now()
    })
    .catch(() => undefined)
    .finally(() => {
      touchIdAsking = false
    })
}

export const systemPreferences = loud('systemPreferences', {
  /**
   * The screen grant is the app's, and the app answers for it (core/shell ·
   * ScreenRecording): the daemon records nothing itself, but remote control is
   * refused or offered on this answer, so "unknown" would hide the switch.
   */
  getMediaAccessStatus: (media: string): string => {
    if (media !== 'screen' || !launch.nativeShell) return 'unknown'
    // Synchronous to main's code, so it is a cache the app fills as it answers.
    if (grantStatus !== null && Date.now() - grantAt < GRANT_TTL_MS) return grantStatus
    if (!grantAsking) void refreshScreenGrant()
    return grantStatus ?? 'unknown'
  },
  /**
   * BOTH GRANTS, ASKED OF THE APP AND ANSWERED (not Electron's: main reaches it
   * by name where it exists). The two reads above are synchronous, so they
   * hand back what the cache held: nothing before the first answer, and the
   * OLD answer for one read after a switch in System Settings. The remote desk
   * decides "restart to finish" by comparing the screen grant with a fresh
   * process's, so a cold or stale cache read as that state on a Mac with
   * nothing to restart for. A decision waits here first; a mute app costs it
   * GRANT_SETTLE_MS and then it goes on with what is held.
   */
  settleGrants: async (): Promise<void> => {
    if (!launch.nativeShell) return
    const now = Date.now()
    const asks: Array<Promise<void>> = []
    if (grantStatus === null || now - grantAt >= GRANT_TTL_MS) asks.push(refreshScreenGrant())
    if (axStatus === null || now - axAt >= GRANT_TTL_MS) asks.push(refreshAxGrant())
    if (asks.length === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const giveUp = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, GRANT_SETTLE_MS)
    })
    await Promise.race([Promise.all(asks).then(() => undefined), giveUp])
    if (timer !== undefined) clearTimeout(timer)
  },
  /**
   * Accessibility, asked of the app that needs it (core/shell · Accessibility,
   * AXIsProcessTrusted): remote control's clicks and keystrokes are offered or
   * refused on this answer, and the daemon has no grant of its own.
   */
  isTrustedAccessibilityClient: (prompt?: boolean): boolean => {
    if (!launch.nativeShell) return false
    // Asking with the prompt is what puts the app in the Settings list: it is
    // a different call from the status read (Electron does the same).
    if (prompt === true && axStatus !== true) {
      if (!axPromptAsking) {
        axPromptAsking = true
        void askShell('$shell:grant', [{ name: 'accessibility', prompt: true }])
          .then((answer) => {
            axStatus = (answer as { status?: unknown } | null)?.status === 'granted'
            axAt = Date.now()
          })
          .catch((error: unknown) => console.error(`[cookrewd] the accessibility prompt failed: ${String(error)}`))
          .finally(() => {
            axPromptAsking = false
          })
      }
      return axStatus ?? false
    }
    if (axStatus !== null && Date.now() - axAt < GRANT_TTL_MS) return axStatus
    if (!axAsking) void refreshAxGrant()
    return axStatus ?? false
  },
  /**
   * Touch ID is the app's to present (core/shell · TouchID): the daemon has no
   * identity of its own. Synchronous to main, so a cache the app fills, warmed
   * at connect; a sensor can come and go (a lid closed on a desk display).
   */
  canPromptTouchID: (): boolean => {
    if (!launch.nativeShell) return false
    if (touchIdAt === 0 || Date.now() - touchIdAt >= GRANT_TTL_MS) refreshTouchId()
    return touchIdAvailable
  },
  /**
   * The system's own sheet, drawn by the app over its window. Electron's
   * contract: resolves on a finger, rejects on anything else — a cancel too.
   */
  promptTouchID: async (reason?: unknown): Promise<void> => {
    if (!launch.nativeShell) throw new Error('cookrewd has no Touch ID to ask')
    const why = typeof reason === 'string' ? reason : ''
    const answer = (await askShell('$shell:touchid', [{ op: 'prompt', reason: why }], TOUCH_ID_ASK_MS)) as { result?: unknown } | null
    const result = typeof answer?.result === 'string' ? answer.result : 'refused'
    if (result === 'unavailable') {
      touchIdAvailable = false
      touchIdAt = Date.now()
    }
    if (result !== 'approved') throw new Error(`Touch ID ${result}`)
  },
  getUserDefault: (): undefined => undefined
})

/**
 * THE SCREENS, AS THE APP SEES THEM (core/shell · the app's Displays). main asks
 * synchronously (screen.getAllDisplays), so these are a cache the app fills:
 * read once when first asked, and again when it is older than a few seconds.
 */
interface ShownDisplay {
  readonly id: number
  readonly bounds: { x: number; y: number; width: number; height: number }
  readonly size: { width: number; height: number }
  readonly scaleFactor: number
}
const DISPLAY_TTL_MS = 10_000
let displays: { list: ShownDisplay[]; primary: number; at: number } | null = null
let displaysAsking = false

function refreshDisplays(): void {
  if (!launch.nativeShell || displaysAsking) return
  displaysAsking = true
  void askShell('$shell:screen', [{ op: 'displays' }])
    .then((answer) => {
      const a = answer as { displays?: unknown; primary?: unknown } | null
      const list: ShownDisplay[] = []
      for (const raw of Array.isArray(a?.displays) ? a.displays : []) {
        const d = raw as { id?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown; scaleFactor?: unknown }
        const id = Number(d.id)
        const w = Number(d.width)
        const h = Number(d.height)
        if (!Number.isFinite(id) || !Number.isFinite(w) || !Number.isFinite(h)) continue
        const scale = Number(d.scaleFactor) > 0 ? Number(d.scaleFactor) : 1
        list.push({ id, bounds: { x: Number(d.x) || 0, y: Number(d.y) || 0, width: w, height: h }, size: { width: Math.round(w * scale), height: Math.round(h * scale) }, scaleFactor: scale })
      }
      displays = { list, primary: Number(a?.primary) || list[0]?.id || 0, at: Date.now() }
    })
    .catch((error: unknown) => console.error(`[cookrewd] the app did not say what screens it has: ${String(error)}`))
    .finally(() => {
      displaysAsking = false
    })
}

const shownDisplays = (): ShownDisplay[] => {
  if (displays === null || Date.now() - displays.at > DISPLAY_TTL_MS) refreshDisplays()
  return displays?.list ?? []
}

export const screen = loud('screen', Object.assign(new EventEmitter(), {
  getAllDisplays: (): unknown[] => shownDisplays(),
  getPrimaryDisplay: (): unknown => {
    const list = shownDisplays()
    return list.find((d) => d.id === displays?.primary) ?? list[0] ?? { id: 0, bounds: { x: 0, y: 0, width: 0, height: 0 }, size: { width: 0, height: 0 }, scaleFactor: 1 }
  }
}))

/**
 * THE SCREENS' PICTURES, TAKEN BY THE APP (core/shell · Frames): the daemon has
 * no window to capture with, and the grant is the app's. Frames come already
 * fitted to the thumbnail size asked for and already JPEG, as
 * use-source-electron.ts reads them.
 */
export const desktopCapturer = {
  getSources: async (options?: { types?: readonly string[]; thumbnailSize?: { width?: number; height?: number } }): Promise<unknown[]> => {
    if (!launch.nativeShell) return []
    const maxSide = Math.max(16, Math.round(options?.thumbnailSize?.width ?? 1280))
    const answer = (await askShell('$shell:screen', [{ op: 'frames', maxSide }])) as { frames?: unknown } | null
    const sources: unknown[] = []
    for (const raw of Array.isArray(answer?.frames) ? answer.frames : []) {
      const f = raw as { displayId?: unknown; jpeg?: unknown; width?: unknown; height?: unknown }
      const jpeg = f.jpeg instanceof Uint8Array ? f.jpeg : null
      sources.push({
        id: `screen:${String(f.displayId ?? '')}`,
        name: `Screen ${String(f.displayId ?? '')}`,
        display_id: String(f.displayId ?? ''),
        thumbnail: imageOf(jpeg, Number(f.width) || 0, Number(f.height) || 0)
      })
    }
    return sources
  }
}

const emptyImage = (): unknown => loud('NativeImage', { isEmpty: (): boolean => true, toPNG: (): Buffer => Buffer.alloc(0), toDataURL: (): string => '', getSize: () => ({ width: 0, height: 0 }) })
export const nativeImage = loud('nativeImage', { createEmpty: emptyImage, createFromPath: emptyImage, createFromBuffer: emptyImage, createFromDataURL: emptyImage })

export const net = loud('net', { fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> => fetch(input, init) })

/** A pair whose second port, handed to the owner window, is relayed across the owner link. */
export class MessageChannelMain {
  readonly port1: RelayedPort
  readonly port2: PendingPort
  constructor() {
    const { port1, port2 } = portHub.channel()
    this.port1 = port1
    this.port2 = port2
  }
}

// A session's own protocol: the guest machine's scheme (machine-guest-install.ts) has no window to be
// served to here, so handling it is nothing.
const emptySession = (): unknown => loud('session.instance', { protocol: loud('session.protocol', { handle: (): void => undefined }) })
export const session = loud('session', { defaultSession: emptySession(), fromPartition: emptySession })
/** Schemes registered before `ready` are for pages, and the daemon draws none. */
export const protocol = loud('protocol', { registerSchemesAsPrivileged: (): void => undefined })
export const webUtils = loud('webUtils', {})

export default {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Menu,
  Tray,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  shell,
  clipboard,
  systemPreferences,
  screen,
  desktopCapturer,
  nativeImage,
  net,
  MessageChannelMain,
  session,
  protocol,
  webUtils
}
