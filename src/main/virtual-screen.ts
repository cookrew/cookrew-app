import { spawn as spawnProcess } from 'node:child_process'

/**
 * THE PHONE-SHAPED SCREEN: a display the size of the phone that asked for it.
 *
 * Sharing the Mac's own 1728×1117 screen to a phone squeezes a desktop into a
 * slab and gives the phone's gestures a landscape canvas. A virtual display the
 * shape of the phone is what a remote-control app does instead: the window the
 * viewer picks is moved onto it, and the phone sees a phone.
 *
 * The screen is made by macOS's private CGVirtualDisplay class from one
 * long-lived osascript (JavaScript for Automation) — the same way mac-bridge.ts
 * drives the hand, and for the same reason: no helper binary to build, sign or
 * notarise. The display lives exactly as long as that process: stop() kills it
 * and the display goes with it, which is also what happens if the app dies.
 *
 * Capture needs nothing new. A virtual display is a display: `screencapture -R`
 * over its bounds works, and CGEvent coordinates in the same space land on it
 * (proven on macOS 27.2 on 2026-11-30: 1440×3120 created, captured, clicked).
 */

export interface VirtualScreenSize {
  readonly width: number
  readonly height: number
  /** What the display server is told to draw in pixels per point. */
  readonly scale: number
}

export interface VirtualDisplay {
  readonly id: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A phone's viewport, as the page reports it. */
export interface PhoneViewport {
  readonly width: number
  readonly height: number
  readonly dpr: number
}

/** Below this a display is not useful; above it the window server refuses it. */
const MIN_SIDE = { width: 320, height: 568 }
const MAX_SIDE = 6016
/** The display is asked for at the phone's real pixels; macOS draws it at 2. */
const SCALE = 2

const whole = (n: number, fallback: number): number => (Number.isFinite(n) && n >= 1 ? Math.round(n) : fallback)

/**
 * What to ask the display server for: the phone's pixels, kept in the phone's
 * shape, inside what a display may be. A viewport that makes no sense (a page
 * mid-layout, a phone that lied) gets the smallest sensible screen rather than
 * a failed session.
 */
export function phoneScreenSize(viewport: PhoneViewport): VirtualScreenSize {
  const dpr = Number.isFinite(viewport.dpr) && viewport.dpr >= 1 && viewport.dpr <= 8 ? viewport.dpr : 2
  let width = whole(viewport.width * dpr, MIN_SIDE.width)
  let height = whole(viewport.height * dpr, MIN_SIDE.height)
  const ratio = width / height
  // Keep the shape when a side is clamped: a phone that is taller than the
  // server draws would otherwise arrive stretched.
  if (Number.isFinite(ratio) && ratio > 0) {
    if (width > MAX_SIDE) {
      width = MAX_SIDE
      height = Math.round(width / ratio)
    }
    if (height > MAX_SIDE) {
      height = MAX_SIDE
      width = Math.round(height * ratio)
    }
  }
  return {
    width: Math.max(MIN_SIDE.width, Math.min(MAX_SIDE, width)),
    height: Math.max(MIN_SIDE.height, Math.min(MAX_SIDE, height)),
    scale: SCALE
  }
}

/**
 * The script one holder runs: make the display, answer with where it landed,
 * then wait forever. Nothing here takes a value from outside the call — the
 * size and the name are the ones passed in, written as numbers and a string.
 */
export function holdScript(size: VirtualScreenSize, name: string): string {
  const { width, height, scale } = size
  return `
ObjC.import('Foundation')
ObjC.import('AppKit')
ObjC.import('CoreGraphics')

const mode = $.CGVirtualDisplayMode.alloc.initWithWidthHeightRefreshRate(${width}, ${height}, 60)
const desc = $.CGVirtualDisplayDescriptor.alloc.init
desc.name = ${JSON.stringify(name)}
desc.maxPixelsWide = ${width}
desc.maxPixelsHigh = ${height}
desc.serialNum = 7734
desc.productID = 0x1234
desc.vendorID = 0x4321
const display = $.CGVirtualDisplay.alloc.initWithDescriptor(desc)
const settings = $.CGVirtualDisplaySettings.alloc.init
settings.setModes($.NSArray.arrayWithObject(mode))
settings.hiDPI = ${scale}
if (!display.applySettings(settings)) throw new Error('the display server refused the screen')
delay(0.5)
const id = display.displayID
const b = $.CGDisplayBounds(id)
console.log(JSON.stringify({ id, x: b.origin.x, y: b.origin.y, width: b.size.width, height: b.size.height }))
for (;;) delay(1)
`
}

/** What a holder is, as this module needs it: a process with a voice. */
interface Holder {
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  readonly stderr: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  on(event: 'exit', listener: (code: number | null) => void): unknown
  kill(signal?: string): boolean
}

const sameSize = (a: VirtualScreenSize | null, b: VirtualScreenSize): boolean =>
  a !== null && a.width === b.width && a.height === b.height && a.scale === b.scale

/** How a holder is made; the default is osascript running the script above. */
export type HolderSpawner = (size: VirtualScreenSize, name: string) => Holder

export class VirtualScreen {
  private holder: Holder | null = null
  private size: VirtualScreenSize | null = null
  private display: VirtualDisplay | null = null
  private readonly spawn: HolderSpawner

  constructor(deps: { spawn?: HolderSpawner } = {}) {
    this.spawn =
      deps.spawn ??
      ((size, name) =>
        spawnProcess('/usr/bin/osascript', ['-l', 'JavaScript', '-e', holdScript(size, name)], { stdio: ['ignore', 'pipe', 'pipe'] }) as unknown as Holder)
  }

  /** The display this Mac is holding for a phone, if any. */
  held(): VirtualDisplay | null {
    return this.holder === null ? null : this.display
  }

  /**
   * Make the screen, or answer the one already up when it is the same size.
   * Null when the display server would not have it (or the script failed).
   */
  start(size: VirtualScreenSize, name = 'Cookrew Phone'): Promise<VirtualDisplay | null> {
    if (this.holder !== null && sameSize(this.size, size) && this.display !== null) return Promise.resolve(this.display)
    this.stop()
    return new Promise<VirtualDisplay | null>((resolve) => {
      let settled = false
      const settle = (value: VirtualDisplay | null): void => {
        if (settled) return
        settled = true
        resolve(value)
      }
      let holder: Holder
      try {
        holder = this.spawn(size, name)
      } catch {
        return settle(null)
      }
      this.holder = holder
      this.size = size
      this.display = null
      let answered = false
      let said = ''
      // JavaScript for Automation's console.log writes to stderr; a holder built
      // elsewhere may write to stdout. Either line is the answer.
      const read = (chunk: Buffer, diagnostic: boolean): void => {
        const text = chunk.toString()
        if (diagnostic) said = said || text.trim()
        if (answered) return
        for (const line of text.split('\n')) {
          if (!line.startsWith('{')) continue
          try {
            const display = JSON.parse(line) as VirtualDisplay
            if (typeof display.id !== 'number' || display.id <= 0) continue
            answered = true
            this.display = display
            settle(display)
            return
          } catch {
            // Not the line (a partial write): the rest carries it.
          }
        }
      }
      holder.stdout.on('data', (chunk: Buffer) => read(chunk, false))
      holder.stderr.on('data', (chunk: Buffer) => read(chunk, true))
      holder.on('exit', () => {
        if (this.holder === holder) {
          this.holder = null
          this.display = null
          this.size = null
        }
        if (!answered) settle(null)
        void said
      })
    })
  }

  /** The display goes with the process that made it. */
  stop(): void {
    const holder = this.holder
    this.holder = null
    this.display = null
    this.size = null
    if (holder !== null) {
      try {
        holder.kill()
      } catch {
        // Already gone: the display went with it.
      }
    }
  }
}
