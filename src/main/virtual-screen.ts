import { spawn as spawnProcess } from 'node:child_process'
import type { PhoneViewport } from '../shared/phone-screen'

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
// The pipe closes on parent exit, even if Electron could not run its quit hook.
while ($.NSFileHandle.fileHandleWithStandardInput.availableData.length > 0) delay(0.01)
`
}

/** What a holder is, as this module needs it. */
interface Holder {
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  readonly stderr: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  on(event: 'exit', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(): boolean
}

const START_MS = 5_000
const MAX_REPLY = 8192
const sameSize = (a: VirtualScreenSize, b: VirtualScreenSize): boolean =>
  a.width === b.width && a.height === b.height && a.scale === b.scale

function displayOf(line: string): VirtualDisplay | null {
  try {
    const { id, x, y, width, height } = JSON.parse(line) as Partial<VirtualDisplay>
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
      typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y) ||
      typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
      typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return null
    return { id, x, y, width, height }
  } catch {
    return null
  }
}

export type HolderSpawner = (size: VirtualScreenSize, name: string) => Holder

interface Held {
  readonly holder: Holder
  readonly size: VirtualScreenSize
  readonly promise: Promise<VirtualDisplay | null>
  readonly finish: (display: VirtualDisplay | null) => void
  display: VirtualDisplay | null
}

const spawnHolder: HolderSpawner = (size, name) =>
  spawnProcess('/usr/bin/osascript', ['-l', 'JavaScript', '-e', holdScript(size, name)], { stdio: ['pipe', 'pipe', 'pipe'] })

export class VirtualScreen {
  private current: Held | null = null

  constructor(private readonly deps: { spawn?: HolderSpawner; onExit?: () => void } = {}) {}

  held(): VirtualDisplay | null {
    return this.current?.display ?? null
  }

  start(size: VirtualScreenSize, name = 'Cookrew Phone'): Promise<VirtualDisplay | null> {
    if (this.current && sameSize(this.current.size, size)) return this.current.promise
    this.stop()
    let holder: Holder
    try {
      holder = (this.deps.spawn ?? spawnHolder)(size, name)
    } catch {
      return Promise.resolve(null)
    }
    let resolve = (_display: VirtualDisplay | null): void => undefined
    const promise = new Promise<VirtualDisplay | null>((done) => { resolve = done })
    const timer = setTimeout(() => this.stop(), START_MS)
    timer.unref()
    const finish = (display: VirtualDisplay | null): void => { clearTimeout(timer); resolve(display) }
    const held: Held = { holder, size, promise, finish, display: null }
    this.current = held
    this.watch(held)
    return promise
  }

  private watch(held: Held): void {
    const ended = (): void => {
      if (this.current !== held) return
      this.stop()
      if (held.display) this.deps.onExit?.()
    }
    held.holder.on('exit', ended)
    held.holder.on('error', ended)
    // JXA's console.log writes to stderr. Assemble lines independently on each pipe.
    for (const stream of [held.holder.stdout, held.holder.stderr]) {
      let rest = ''
      stream.on('data', (chunk) => {
        if (this.current !== held || held.display) return
        const lines = (rest + chunk.toString()).split('\n')
        rest = (lines.pop() ?? '').slice(-MAX_REPLY)
        const display = lines.map(displayOf).find((line) => line !== null)
        if (display) {
          held.display = display
          held.finish(display)
        }
      })
    }
  }

  stop(): void {
    const held = this.current
    this.current = null
    if (!held) return
    held.finish(null)
    try {
      held.holder.kill()
    } catch {
      // Already gone: the display went with it.
    }
  }
}
