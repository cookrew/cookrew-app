import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { nativeImage, systemPreferences } from 'electron'
import type { Roi, UseTarget } from '../shared/use-url'
import { useUrl } from '../shared/use-url'
import { AdbDevice, adbRunner } from './adb-device'
import type { BrowserInstance } from './browser-instance'
import { CamDevice } from './cam-device'
import { cameraAccess, ElectronCaptureHost } from './capture-host'
import type { RemoteState } from '../shared/remote-access'
import { LinuxScreenDevice, linuxScreenRefusal, linuxSources } from './linux-screen'
import { LinuxWindowDevice, windowStack } from './linux-window-device'
import { machineX11 } from './linux-windows'
import { linuxHandFor, type LinuxHand } from './linux-input'
import { MachineScreenDevice } from './machine-screen-device'
import type { MachineCall } from './machine-cast-line'
import { listMacScreens, MacInput, macWindowAlive, macUnlockOp, type MacWindow } from './mac-bridge'
import { macAx, type MacAx } from './mac-ax'
import { PixelInstance, type PixelDevice, type RemoteGate } from './pixel-instance'
import type { SettingsPane } from './remote-desk'
import { SCREEN_FRAME_MAX_SIDE, ScreenDevice, screenCaptureRunner, screenFiles } from './screen-device'
import type { ScreenStreamer } from './shell-stream'
import { captureRects, displayArea, screenExtent, grabScreenFrames, windowThumbs, grabSources, openAccessibilitySettings, openScreenRecordingSettings, primaryDisplayId, readMachineClipboard } from './use-source-electron'
import { macSources } from './use-source-mac'
import type { UseSourceProvider } from './use-source-service'
import type { FrameEncoder } from './shell-image'
import type { MacFocusReader } from './shell-focus'
import { fileWindowMemory } from './use-window-memory'
import type { WindowsHand } from './windows-input'
import { WindowsScreenDevice, windowsSources } from './windows-screen'

/**
 * THE USES, BUILT FOR THIS MAC (computer, phone and hardware use).
 *
 * Every device is plain code against small deps (adb-device.ts,
 * screen-device.ts, cam-device.ts); this is the one place that hands them
 * Electron and the machine: nativeImage for JPEG work, systemPreferences for
 * the grants, the capture host for cameras, one input hand for the Mac.
 */

const ADB_PLACES = ['/opt/homebrew/bin/adb', '/usr/local/bin/adb', path.join(homedir(), 'Library/Android/sdk/platform-tools/adb')]

/** adb on PATH, else where Homebrew and the Android SDK put it — a GUI launch's PATH is short. */
export function findAdb(pathEnv: string | undefined = process.env.PATH): string | null {
  for (const dir of (pathEnv ?? '').split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, 'adb'))) return path.join(dir, 'adb')
  }
  return ADB_PLACES.find((place) => existsSync(place)) ?? null
}

/** JPEG or PNG in; cropped by fractions, fitted to the long side, JPEG out. */
export function encodeJpeg(input: Buffer, crop: Roi | null, maxSide: number, quality = 70): Buffer {
  let image = nativeImage.createFromBuffer(input)
  if (image.isEmpty()) throw new Error('the captured image could not be read')
  if (crop) {
    const size = image.getSize()
    image = image.crop({
      x: Math.round(crop.x * size.width),
      y: Math.round(crop.y * size.height),
      width: Math.max(1, Math.round(crop.width * size.width)),
      height: Math.max(1, Math.round(crop.height * size.height))
    })
  }
  const { width, height } = image.getSize()
  const k = maxSide / Math.max(width, height)
  if (k < 1) image = image.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' })
  return image.toJPEG(Math.max(1, Math.min(100, Math.round(quality))))
}

export interface UseInstances {
  makeInstance(target: UseTarget, node: { id: string }): BrowserInstance | null
  /** The window picker's source for this machine; null where there is none. */
  sources(): UseSourceProvider | null
  /** Types a password at this Mac's lock screen. Only remote-unlock.ts calls this. */
  typeAtLock(password: string): Promise<void>
  /** The device of a card of another machine's screen; null for any other card. */
  machineCard(card: string): MachineScreenDevice | null
  /** Every live card hears its status again. */
  refresh(): void
  /** Every live card looks at its device now. */
  wake(): void
  dispose(): void
}

export interface UseInstancesOptions {
  readonly captureDir: string
  /** The remote desk, bound to this card: every computer screen goes through it. */
  readonly remote: (card: string) => RemoteGate
  /** What stands in the way of reading this machine's screen. */
  readonly blocked: () => Promise<RemoteState | null>
  readonly phoneDisplayId?: () => number | undefined
  readonly phoneWindow?: (card: string, window: MacWindow | undefined) => boolean
  /** A window staged for another card's phone screen: no ordinary card may show or drive it. */
  readonly phoneWindowReserved?: (card: string, windowId: number) => boolean
  /** A card went blind: its held picture must go too. */
  readonly onBlocked?: (card: string) => void
  /** A card's session ended: nothing of it may stay on the board. */
  readonly onRested?: (card: string) => void
  /** A card found its window again under a new id. */
  readonly onRebound?: (card: string) => void
  /** What cards remember of their windows; absent: nothing across a restart. */
  readonly windowsFile?: string
  readonly platform?: NodeJS.Platform
  /** Linux's hand (linux-input.ts), shared with the desk so both say the same thing about xdotool. */
  readonly linuxHand?: LinuxHand
  /** A PC's hand under the MyGo app (windows-input.ts). Absent: Windows shares no screen (the Electron build). */
  readonly windowsHand?: WindowsHand
  /** A System Settings page, opened on its switch (settings-guide.ts). */
  readonly settingsGuide?: (pane: 'screen' | 'accessibility') => Promise<void>
  /** Frames' image work, where nativeImage cannot do it (shell-image.ts · cookrewd). Absent: encodeJpeg. */
  readonly encode?: FrameEncoder
  /** What has a Mac's keyboard focus, asked of the MyGo app (shell-focus.ts). Absent: a phone's keyboard is ⌨'s alone. */
  readonly focus?: MacFocusReader
  /** Another machine of the account: its calls and its name (machine-screen-device.ts). Absent: no card shows one. */
  readonly machine?: (id: string) => { readonly call: MachineCall; name(): string }
  /** A display region streamed by the MyGo app (shell-stream.ts). Absent: every desk frame is a screencapture. */
  readonly stream?: ScreenStreamer
}

/** A capture cut off by a kill leaves a picture of the screen here, under its own name. */
function sweepCaptures(dir: string): void {
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith('cookrew-roi-')) rmSync(path.join(dir, name), { force: true })
    }
  } catch (error) {
    console.error('Failed to clear old captures:', error)
  }
}

export function createUseInstances(options: UseInstancesOptions): UseInstances {
  const platform = options.platform ?? process.platform
  const encode = options.encode ?? encodeJpeg
  const live = new Map<string, PixelInstance>()
  const screenAccess = (): string => systemPreferences.getMediaAccessStatus('screen')
  mkdirSync(options.captureDir, { recursive: true, mode: 0o700 })
  sweepCaptures(options.captureDir)
  let hand: MacInput | null = null
  let linuxHand: LinuxHand | null = options.linuxHand ?? null
  const linuxHandOf = (): LinuxHand => (linuxHand ??= linuxHandFor(process.env, () => linuxScreenRefusal(process.env)))
  const x11 = machineX11(process.env, process.pid)
  const stack = windowStack()
  let host: ElectronCaptureHost | null = null
  const handOf = (): MacInput => (hand ??= new MacInput())
  let ax: MacAx | null = null
  const axOf = (): MacAx => (ax ??= macAx())
  const hostOf = (): ElectronCaptureHost => (host ??= new ElectronCaptureHost(path.join(options.captureDir, 'capture-host.html')))

  /** Nothing is using the keyboard: the helper holding the Accessibility grant can go. */
  const releaseHand = (): void => {
    if ([...live.values()].every((instance) => instance.stopped || !instance.rests || instance.resting)) hand?.closeWhenIdle()
  }

  const physicalScreens = async () => {
    const screens = await listMacScreens()
    const virtual = options.phoneDisplayId?.()
    if (virtual === undefined && !screens.displays.some((display) => display.phoneScreen)) return screens
    const displays = screens.displays.filter((display) => display.id !== virtual && !display.phoneScreen)
      .map((display, i) => ({ ...display, index: i + 1 }))
    return { ...screens, displays }
  }

  const machineCards = new Map<string, MachineScreenDevice>()

  const deviceFor = (target: UseTarget, card: string): PixelDevice | null => {
    machineCards.delete(card)
    if (target.machine !== undefined) {
      const there = options.machine?.(target.machine)
      if (!there) return null
      const device = new MachineScreenDevice(target, { ...there, changed: () => live.get(card)?.refreshStatus() })
      machineCards.set(card, device)
      return device
    }
    switch (target.kind) {
      case 'adb': {
        const adb = findAdb()
        // Not installed is a card that says how to install it, not a card that is missing.
        const run = adb ? adbRunner(adb) : () => Promise.reject(new Error('adb is not installed — brew install android-platform-tools'))
        return new AdbDevice(target, { run, toJpeg: (png, maxSide) => encode(png, null, maxSide) })
      }
      case 'screen':
      case 'window':
        if (platform === 'win32') {
          const hand = options.windowsHand
          if (!hand) return null
          return new WindowsScreenDevice(target, {
            remote: options.remote(card),
            frames: () => grabScreenFrames(SCREEN_FRAME_MAX_SIDE),
            primaryDisplayId,
            hand
          })
        }
        if (platform === 'linux' && target.kind === 'window') {
          return new LinuxWindowDevice(target, {
            remote: options.remote(card),
            hand: linuxHandOf(),
            stack,
            screen: screenExtent,
            x11,
            crop: async (rect) => (await captureRects([rect], SCREEN_FRAME_MAX_SIDE))[0] ?? null,
            readClipboard: readMachineClipboard
          })
        }
        if (platform === 'linux') {
          return new LinuxScreenDevice(target, {
            remote: options.remote(card),
            frames: () => grabScreenFrames(SCREEN_FRAME_MAX_SIDE),
            primaryDisplayId,
            area: displayArea,
            hand: linuxHandOf(),
            readClipboard: readMachineClipboard
          })
        }
        if (platform !== 'darwin') return null
        return new ScreenDevice(target, {
          list: physicalScreens,
          ...(target.phoneScreen ? { phoneWindow: (window: MacWindow | undefined) => options.phoneWindow?.(card, window) === true } : {}),
          windowAlive: (id) => macWindowAlive(id),
          capture: screenCaptureRunner,
          read: screenFiles.read,
          remove: screenFiles.remove,
          encode,
          remote: options.remote(card),
          hand: handOf,
          ...(target.phoneScreen ? {} : { readClipboard: readMachineClipboard, ax: axOf() }),
          ...(options.phoneWindowReserved ? { reserved: (id: number) => options.phoneWindowReserved?.(card, id) === true } : {}),
          tmp: options.captureDir,
          ...(options.focus ? { focus: options.focus } : {}),
          ...(options.stream ? { stream: options.stream } : {}),
          rebound: () => options.onRebound?.(card),
          ...(!target.phoneScreen && options.windowsFile ? { memory: fileWindowMemory(options.windowsFile, card) } : {})
        })
      case 'cam':
        return new CamDevice(target, { host: hostOf, cameraAccess })
      default:
        return null
    }
  }

  return {
    makeInstance(target, node) {
      const device = deviceFor(target, node.id)
      if (!device) return null
      const instance = new PixelInstance({ url: useUrl(target), device, onBlocked: () => options.onBlocked?.(node.id), onRest: () => {
          releaseHand()
          options.onRested?.(node.id)
        } })
      live.set(node.id, instance)
      return instance
    },
    sources() {
      if (platform === 'linux') return linuxSources({ blocked: options.blocked, grab: grabSources, primaryDisplayId, x11, cropThumbs: windowThumbs })
      if (platform === 'win32') return options.windowsHand ? windowsSources({ blocked: options.blocked, grab: grabSources, primaryDisplayId }) : null
      if (platform !== 'darwin') return null
      return macSources({
        blocked: options.blocked,
        screens: physicalScreens,
        grab: grabSources,
        selfPid: process.pid,
        openSettings: (pane: SettingsPane) =>
          pane === 'accessibility' ? openAccessibilitySettings(options.settingsGuide) : openScreenRecordingSettings(screenAccess(), options.settingsGuide)
      })
    },
    machineCard: (card) => (live.get(card)?.stopped === false ? (machineCards.get(card) ?? null) : null),
    refresh() {
      for (const [card, instance] of live) {
        if (instance.stopped) live.delete(card)
        else instance.refreshStatus()
      }
    },
    wake() {
      for (const instance of live.values()) instance.wake()
    },
    typeAtLock: (password) => handOf().send(macUnlockOp(password)).finally(releaseHand),
    dispose() {
      hand?.close()
      hand = null
      host?.dispose()
      host = null
    }
  }
}
