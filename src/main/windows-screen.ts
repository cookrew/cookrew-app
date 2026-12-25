import type { UseTarget } from '../shared/use-url'
import type { RemoteState } from '../shared/remote-access'
import { blockedSourceList, emptySourceList, readySourceList, type UseSourceList } from '../shared/use-sources'
import { pickDisplay, screenRow, type LinuxFrame } from './linux-screen'
import { COMPUTER_PACE, DeviceBlockedError, type PixelDevice, type PixelFrame, type RemoteGate } from './pixel-instance'
import { THUMB_SIZE, type SourceGrab } from './use-source-mac'
import type { UseSourceProvider } from './use-source-service'
import type { Gesture, ScreenPoints } from './vphone-input'
import type { WindowsHand } from './windows-input'

/**
 * THE WHOLE SCREEN OF A PC, UNDER THE MYGO APP.
 *
 * `screen://main` and `screen://<n>` work as on Linux, a frame at a time: each
 * is one desktopCapturer call, which under the native shell is the app's own
 * picture of every display (electron-shim.ts · desktopCapturer → `$shell:screen`,
 * native/shell_capture_windows.go: GDI, at the monitors' own pixels).
 *
 * Input goes the way it goes everywhere: the desk decides (the machine switch,
 * the card's grant, a served workspace, Stop), then the hand (windows-input.ts)
 * hands the gesture to the app with the display the last frame was of and that
 * frame's size; the app lays the point on that monitor. A point is a ratio of
 * the picture the viewer was shown, so a phone's small frame and a desktop's
 * large one land on the same pixel.
 *
 * One window, and a region, are refused in a sentence: a PC shares whole displays.
 * The Electron build of Windows never makes one of these (use-instances.ts).
 */

export const WINDOWS_NO_WINDOW = 'This card shows a whole display: one window cannot be shown on a PC yet'
export const WINDOWS_NO_REGION = 'A region of the screen cannot be shown on a PC yet: share the entire screen'
export const WINDOWS_NO_WINDOWS = 'One window cannot be shown on a PC yet: share the entire screen'

export interface WindowsScreenDeps {
  remote: RemoteGate
  /** One picture of every display, each with its id (the app's: a monitor's). */
  frames(): Promise<readonly LinuxFrame[]>
  primaryDisplayId(): string | null
  hand: WindowsHand
}

/** The display the last frame was of, at that frame's size: what a point is a ratio of. */
interface Shown {
  readonly displayId: string
  readonly width: number
  readonly height: number
}

export class WindowsScreenDevice implements PixelDevice {
  /** Watched as often as a Mac's screen is by screencapture; with no pace it was one picture every 800 ms (a phone's poll). */
  readonly pace = COMPUTER_PACE
  readonly remote: RemoteGate
  private shown: Shown | null = null

  constructor(
    readonly target: UseTarget,
    private readonly deps: WindowsScreenDeps
  ) {
    this.remote = deps.remote
  }

  private async frame(): Promise<LinuxFrame & { readonly jpeg: Buffer }> {
    if (this.target.kind === 'window') throw new Error(WINDOWS_NO_WINDOW)
    if (this.target.roi) throw new Error(WINDOWS_NO_REGION)
    const blocked = await this.remote.blocked()
    if (blocked) throw new DeviceBlockedError(blocked)
    const frames = await this.deps.frames()
    const frame = pickDisplay(frames, this.target.name, this.deps.primaryDisplayId())
    if (!frame) throw new Error(`Display ${this.target.name} is not connected (this PC has ${frames.length})`)
    if (!frame.jpeg) throw new Error(`The screen capturer gave no picture of display ${this.target.name}`)
    this.shown = { displayId: frame.displayId, width: frame.width, height: frame.height }
    return { ...frame, jpeg: frame.jpeg }
  }

  async open(): Promise<ScreenPoints> {
    const { width, height } = await this.frame()
    return { width, height }
  }

  async capture(): Promise<PixelFrame> {
    const { jpeg, width, height } = await this.frame()
    return { jpeg: jpeg.toString('base64'), points: { width, height } }
  }

  inputRefusal(): string | null {
    return this.deps.remote.inputRefusal() ?? this.deps.hand.refusal()
  }

  async perform(gesture: Gesture): Promise<void> {
    const refusal = this.inputRefusal()
    if (refusal) throw new Error(refusal)
    const blocked = await this.remote.blocked()
    if (blocked) throw new DeviceBlockedError(blocked)
    // A point is a ratio of a picture: with none yet, take one, so it is of what is there.
    if (!this.shown) await this.frame()
    const shown = this.shown as Shown | null
    if (!shown) throw new Error(`The screen capturer gave no picture of display ${this.target.name}`)
    // Asked again before each piece: Stop, or the switch going off, cuts a long paste short.
    await this.deps.hand.send(shown.displayId, { width: shown.width, height: shown.height }, gesture, () => this.remote.inputRefusal() ?? this.remote.agentRefusal())
  }

  /** The session ended: the next frame says again what the display is. */
  rest(): void {
    this.shown = null
  }

  title(): string {
    return this.target.name === 'main' ? 'Main display' : `Display ${this.target.name}`
  }
}

export interface WindowsSourceDeps {
  /** What stands in the way, from the desk (remote-desk.ts). */
  blocked(): Promise<RemoteState | null>
  grab: SourceGrab
  primaryDisplayId(): string | null
}

/** The picker on a PC: its displays, and a note where the Windows tab would list windows. */
export function windowsSources(deps: WindowsSourceDeps): UseSourceProvider {
  return {
    // There is no grant to turn on here.
    openSettings: async (_pane) => undefined,
    async list(): Promise<UseSourceList> {
      try {
        const blocked = await deps.blocked()
        if (blocked) return blockedSourceList(blocked)
        const grabbed = await deps.grab(['screen'], THUMB_SIZE)
        const displays = grabbed.filter((g) => g.id.startsWith('screen:'))
        const main = pickDisplay(displays, 'main', deps.primaryDisplayId())
        return readySourceList({
          windows: [],
          windowsNote: WINDOWS_NO_WINDOWS,
          screens: [...(main ? [screenRow(main, 'main')] : []), ...displays.flatMap((d, i) => (d === main ? [] : [screenRow(d, String(i + 1))]))]
        })
      } catch (error) {
        return emptySourceList('unavailable', error instanceof Error ? error.message : String(error))
      }
    }
  }
}
