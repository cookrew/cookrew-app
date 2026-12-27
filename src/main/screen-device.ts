import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Roi, UseTarget } from '../shared/use-url'
import { windowAppName } from '../shared/use-url'
import type { WindowMemo, WindowMemory } from './use-window-memory'
import { macKeyCode, macKeyFlags, type MacInput, type MacOp, type MacScreens, type MacWindow } from './mac-bridge'
import { AxError, EXIT_MENU_DISABLED, MENU_ASK, formatAxTree, menuMask, type AxElementRef, type AxWindowRef, type KeyModifier, type MacAx } from './mac-ax'
import { COMPUTER_PACE, DeviceBlockedError, DeviceGoneError, STREAM_PACE, type CaptureWant, type ElementAction, type ElementOutcome, type ElementTree, type PixelDevice, type PixelFrame, type PixelPace, type RemoteGate } from './pixel-instance'
import { namedPictures, pictureName, regionKey, type NamedPictures, type PictureRegion } from './named-picture'
import { streamRefusal, type ScreenStreamer } from './shell-stream'
import type { Gesture, PointerCall, ScreenPoints } from './vphone-input'
import { machineCopy } from '../shared/machine-words'
import type { FieldRect, FieldReport } from './page-fields'
import type { MacFocus, MacFocusReader } from './shell-focus'

/**
 * A REGION OF THIS MAC'S SCREEN, AS A PIXEL DEVICE (computer use).
 *
 * `screen://` is a display, `window://<app>[/<title>]` a window — each with
 * an optional `roi` in its own points. The region is resolved to GLOBAL
 * points (the space both `screencapture -R` and CGEvent speak), captured, and
 * every gesture is translated from region points to global points and
 * CLAMPED to the region: a viewer's drag that wanders off the card's frame
 * stops at its edge rather than landing on whatever else is on the desktop.
 *
 * A window is captured by its id (`screencapture -l`), so the card keeps
 * showing it when another window covers it; a display region is captured by
 * rectangle. The window is looked up again at most once a second — it moves,
 * it resizes, it closes and reopens with a new id — and before any input
 * whose last lookup is older than that, so a click never lands where the
 * window used to be.
 *
 * A BOUND CARD (`?id=`, what the picker writes) holds that one window. Its
 * id must still be on screen and still be the app's. Missing from the on-screen
 * list it is asked after directly: alive but off screen is an ordinary offline
 * that recovers by itself, and only a window macOS no longer knows is gone
 * (DeviceGoneError).
 *
 * An app that quit and came back has new window ids, so the card finds its window
 * again by what it remembers (use-window-memory.ts): same app, same title, exactly
 * one such window, and a NEW process. The same process means the app never went, so
 * a window of that title is a sibling. Anything looser would show the owner's other
 * windows on a card meant for one; failing that it stays gone.
 *
 * Nothing is pressed into a window other than the one last captured, for a card by
 * name as much as a bound one: it may be showing something else now.
 *
 * THE DESK DECIDES (remote-desk.ts). Before every frame and every gesture
 * this asks what stands in the way: the lock, Screen Recording, the display.
 * A blocked screen gives no frame and takes no input. Input is off unless the
 * machine switch is on, because a viewer that may drive this Mac is a decision,
 * never a default; a viewer also has to hold the card's own grant.
 */

export interface ScreenDeps {
  list(): Promise<MacScreens>
  /** The app holding this window id anywhere (off screen too), or null when macOS no longer knows it. */
  windowAlive(id: number): Promise<{ readonly app: string } | null>
  /** Runs `screencapture` with these args; the file is the last one. */
  capture(args: readonly string[]): Promise<void>
  read(file: string): Promise<Buffer>
  remove(file: string): Promise<void>
  /** JPEG in, JPEG out: crop (as FRACTIONS of the image, 0..1) then fit the long side; `quality` absent: the encoder's own. */
  encode(jpeg: Buffer, crop: Roi | null, maxSide: number, quality?: number): Buffer | Promise<Buffer>
  remote: RemoteGate
  hand(): MacInput
  readClipboard?: () => string | Promise<string>
  now?: () => number
  tmp?: string
  /** What this card knows of its window, across restarts. */
  memory?: WindowMemory
  /** The card now shows a window it found again: control was given over the old one. */
  rebound?: () => void
  /** A phone session captures only the exact window while it is on that display. */
  phoneWindow?: (window: MacWindow | undefined) => boolean
  /** This window is staged for a phone screen this card is not. */
  reserved?: (windowId: number) => boolean
  /** The windows' accessibility elements (mac-ax.ts). Absent: the card is pixels only. */
  ax?: MacAx
  /** What has the keyboard focus, in global points (shell-focus.ts): a phone raises its keyboard for a field. */
  focus?: MacFocusReader
  /** The app's stream of a display region (shell-stream.ts). Absent: every frame is a screencapture. */
  stream?: ScreenStreamer
  /** Which screens may go by name; this process's own by default. */
  names?: NamedPictures
}

/**
 * How long a refused stream is left alone before it is asked again: a lock
 * lifts in a moment (and until then screencapture shows the lock screen), a
 * Mac too old never streams, anything else is looked at again in a while.
 */
export function streamRetryMs(reason: string): number {
  if (/locked|asleep/.test(reason)) return 1500
  if (/macOS 12\.3/.test(reason)) return Number.POSITIVE_INFINITY
  return 15_000
}

/**
 * The focus as a field report in the REGION's points: a field the card does
 * not show is no field of its (keys would go where the viewer cannot see).
 * A field the system gave no frame for is still a focus, with no rect.
 */
export function focusInRegion(focus: MacFocus | null, region: { x: number; y: number; width: number; height: number }): FieldReport {
  const none: FieldReport = { focus: { editable: false, rect: null, mode: 'text' }, fields: [] }
  if (!focus?.editable) return none
  const r = focus.rect
  if (!r) return { focus: { editable: true, rect: null, mode: focus.mode }, fields: [] }
  const x0 = Math.max(r.x, region.x)
  const y0 = Math.max(r.y, region.y)
  const x1 = Math.min(r.x + r.width, region.x + region.width)
  const y1 = Math.min(r.y + r.height, region.y + region.height)
  if (x1 - x0 < 1 || y1 - y0 < 1) return none
  const rect: FieldRect = [x0 - region.x, y0 - region.y, x1 - x0, y1 - y0]
  return { focus: { editable: true, rect, mode: focus.mode }, fields: [{ rect, mode: focus.mode }] }
}

export const SCREEN_FRAME_MAX_SIDE = 1920
/** A screen's small first picture (ScreenDevice.preview): 360 on its long side at quality 35. */
const PREVIEW_FROM_SIDE = 1280
const PREVIEW_SIDE = 360
const PREVIEW_QUALITY = 35
/** A streamed frame's JPEG quality for JPEG viewers: the same as a fitted screencapture's (shell-image.ts). */
export const SCREEN_STREAM_QUALITY = 70
const RELIST_MS = 1000

const sameApp = (a: string, b: string): boolean => windowAppName(a).toLowerCase() === windowAppName(b).toLowerCase()

/** The window an address names: exact app name first, then a name that contains it; the title must contain the detail. Front-most wins. */
export function findWindow(windows: readonly MacWindow[], app: string, title: string | null): MacWindow | null {
  const wanted = app.toLowerCase()
  const titled = (w: MacWindow): boolean => title === null || w.title.toLowerCase().includes(title.toLowerCase())
  return (
    windows.find((w) => w.app.toLowerCase() === wanted && titled(w)) ??
    windows.find((w) => w.app.toLowerCase().includes(wanted) && titled(w)) ??
    null
  )
}

interface Region {
  /** Global points of the region's top-left, and its size. */
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** For a window: its id and its own bounds (the roi is inside them). */
  readonly window: MacWindow | null
}

/** A roi inside an area, clipped to it; null when nothing of it is inside. */
export function clipRoi(area: { width: number; height: number }, roi: Roi | null): Roi | null {
  if (!roi) return { x: 0, y: 0, width: area.width, height: area.height }
  const x = Math.min(roi.x, area.width)
  const y = Math.min(roi.y, area.height)
  const width = Math.min(roi.width, area.width - x)
  const height = Math.min(roi.height, area.height - y)
  return width >= 16 && height >= 16 ? { x, y, width, height } : null
}

export class ScreenDevice implements PixelDevice {
  private region: Region | null = null
  private screens: MacScreens | null = null
  private listedAt = Number.NEGATIVE_INFINITY
  private boundId: number | undefined
  private bound: WindowMemo | null = null
  /** The window the last frame was of. */
  private capturedId: number | null = null
  /** A live drag in flight: the region its press was checked in, and where its pointer is on the screen. */
  private drag: { readonly region: Region; readonly at: { readonly x: number; readonly y: number } } | null = null
  private readonly file: string
  private readonly now: () => number

  /** The app's stream of this region (shell-stream.ts): its last seq and frame, and until when it is not asked. */
  private streamSeq = 0
  private streamJpeg: string | null = null
  private streamKey = ''
  /** A named picture's size (named-picture.ts); null for a JPEG, which says its own. */
  private streamSize: { readonly width: number; readonly height: number } | null = null
  /** The app's stream whose pictures came out by name as they do as JPEG (shell-stream.ts · stream). */
  private proven: number | null = null
  private streaming = false
  private streamAgainAt = Number.NEGATIVE_INFINITY
  /** Why the stream was last refused, for the log: said once per reason, not per frame. */
  private streamRefused: string | null = null

  readonly remote: RemoteGate
  /** Watched, not sampled: a person following an agent across the desktop. Streamed: as often as frames come. */
  get pace(): PixelPace {
    return this.streaming ? STREAM_PACE : COMPUTER_PACE
  }
  readonly readClipboard?: () => string | Promise<string>
  /** Any key with any modifiers (mac-bridge.ts · macKeyFlags), not only ⌘ with a letter. */
  readonly keyCombos = true
  /** Present where the app can read the focus (shell-focus.ts): PixelInstance watches it for a phone. */
  readonly focusedField?: () => Promise<FieldReport | null>

  constructor(
    readonly target: UseTarget,
    private readonly deps: ScreenDeps
  ) {
    this.remote = deps.remote
    this.readClipboard = deps.readClipboard
    this.now = deps.now ?? Date.now
    this.boundId = target.windowId
    const held = target.windowId ? (deps.memory?.read() ?? null) : null
    if (held && held.from === target.windowId) {
      this.bound = held
      this.boundId = held.id
    }
    this.file = path.join(deps.tmp ?? tmpdir(), `cookrew-roi-${randomUUID()}.jpg`)
    const focus = deps.focus
    if (focus) this.focusedField = () => this.fieldOf(focus)
  }

  /** The focus as this card's field, or null while the screen cannot be read (the lock screen's field is not the phone's). */
  private async fieldOf(focus: MacFocusReader): Promise<FieldReport | null> {
    if (await this.deps.remote.blocked()) return null
    const [answer, region] = await Promise.all([focus(), this.resolve()])
    return focusInRegion(answer, region)
  }

  private async resolve(force = false): Promise<Region> {
    if (!force && this.region && this.now() - this.listedAt < RELIST_MS) return this.region
    const screens = await this.deps.list()
    this.screens = screens
    this.listedAt = this.now()
    let area: { x: number; y: number; width: number; height: number }
    let window: MacWindow | null = null
    if (this.target.kind === 'window') {
      window = this.target.phoneScreen
        ? this.leasedWindow(screens)
        : this.boundId ? await this.boundWindow(screens, this.boundId) : this.namedWindow(screens)
      area = window
    } else {
      const index = this.target.name === 'main' ? 1 : Number(this.target.name)
      const display = screens.displays.find((d) => d.index === index)
      if (!display) throw new Error(`Display ${this.target.name} is not connected (${machineCopy('this Mac', process.platform)} has ${screens.displays.length})`)
      area = display
    }
    if (window && !this.target.phoneScreen && this.deps.reserved?.(window.id)) {
      throw new Error('This window is on a phone screen right now. It comes back when that session ends.')
    }
    const roi = clipRoi(area, this.target.roi)
    if (!roi) throw new Error(`The region ${JSON.stringify(this.target.roi)} lies outside the ${this.target.kind}`)
    this.region = { x: area.x + roi.x, y: area.y + roi.y, width: roi.width, height: roi.height, window }
    return this.region
  }

  private leasedWindow(screens: MacScreens): MacWindow {
    const window = screens.windows.find((one) => one.id === this.target.windowId)
    if (this.deps.phoneWindow?.(window) && window) return window
    throw new Error('The selected window is no longer on the phone screen.')
  }

  private namedWindow(screens: MacScreens): MacWindow {
    const window = findWindow(screens.windows, this.target.name, this.target.detail)
    if (window) return window
    const what = this.target.detail ? `'${this.target.name}' window titled '${this.target.detail}'` : `'${this.target.name}' window`
    throw new Error(`No ${what} is on screen — open it, or bring it to this Space`)
  }

  /** The bound window, or the reason it cannot be shown. A failed lookup throws as itself: that proves nothing closed. */
  private async boundWindow(screens: MacScreens, id: number): Promise<MacWindow> {
    const window = screens.windows.find((w) => w.id === id)
    if (window && sameApp(window.app, this.target.name) && !this.isAnother(window)) {
      this.remember(window, screens)
      return window
    }
    if (!window) {
      const alive = await this.deps.windowAlive(id)
      if (alive && sameApp(alive.app, this.target.name)) {
        throw new Error(`The '${this.target.name}' window is minimised or on another Space — bring it back to see it here`)
      }
    }
    const back = this.cameBack(screens)
    if (back) return back
    const after = this.bound ? ' — open it again, then take a screenshot; if the card still cannot find it, pick the window again' : ''
    throw new DeviceGoneError('window', `The '${this.target.name}' window this card showed has closed${after}`)
  }

  /** The id came round again: same number, another process, so not this window. */
  private isAnother(window: MacWindow): boolean {
    const held = this.bound
    return held !== null && held.id === window.id && held.pid !== null && window.pid !== undefined && held.pid !== window.pid
  }

  private sharing(screens: MacScreens, title: string): readonly MacWindow[] {
    return screens.windows.filter((w) => sameApp(w.app, this.target.name) && w.title === title)
  }

  /** A title macOS is hiding (no Screen Recording) teaches nothing. */
  private remember(window: MacWindow, screens: MacScreens): void {
    const from = this.target.windowId
    if (from === undefined || !window.title) return
    const alone = this.sharing(screens, window.title).length === 1
    const next: WindowMemo = { from, id: window.id, title: window.title, pid: window.pid ?? null, alone }
    const held = this.bound
    if (held && held.id === next.id && held.title === next.title && held.pid === next.pid && held.alone === alone) return
    this.bound = next
    this.deps.memory?.write(next)
  }

  private cameBack(screens: MacScreens): MacWindow | null {
    const held = this.bound
    // A title it shared before: there is no telling which of the two came back.
    if (!held || held.pid === null || !held.alone) return null
    const same = this.sharing(screens, held.title)
    const [window] = same
    if (same.length !== 1 || window.pid === undefined || window.pid === held.pid) return null
    this.boundId = window.id
    this.remember(window, screens)
    this.deps.rebound?.()
    return window
  }

  /** Throws what stands in the way, in the words the card shows. */
  private async mustBeReadable(afterFailure = false): Promise<void> {
    const blocked = await this.deps.remote.blocked(afterFailure ? { afterFailure } : undefined)
    if (blocked) throw new DeviceBlockedError(blocked)
  }

  async open(): Promise<ScreenPoints> {
    await this.mustBeReadable()
    const region = await this.resolve(true)
    return { width: region.width, height: region.height }
  }

  async capture(want?: CaptureWant): Promise<PixelFrame> {
    await this.mustBeReadable()
    const region = await this.resolve(this.target.phoneScreen === true)
    const streamed = await this.fromStream(region, want)
    if (streamed) return streamed
    const args = region.window
      ? ['-x', '-o', '-t', 'jpg', `-l${region.window.id}`, this.file]
      : ['-x', '-t', 'jpg', `-R${region.x},${region.y},${region.width},${region.height}`, this.file]
    try {
      await this.deps.capture(args)
      const raw = await this.deps.read(this.file)
      if (this.target.phoneScreen && !this.deps.phoneWindow?.(region.window ?? undefined)) throw new Error('This phone screen has ended.')
      // A window image is the whole window; its roi is cut out as a fraction
      // of it, which needs no knowledge of the display's pixel scale.
      const w = region.window
      const crop =
        w && this.target.roi
          ? { x: (region.x - w.x) / w.width, y: (region.y - w.y) / w.height, width: region.width / w.width, height: region.height / w.height }
          : null
      // The viewers say how large they show it, and one that gets H.264 wants a sharper source (pixel-instance.ts · CaptureWant).
      const jpeg = want
        ? await this.deps.encode(raw, crop, want.maxSide, want.quality)
        : await this.deps.encode(raw, crop, SCREEN_FRAME_MAX_SIDE)
      this.capturedId = region.window?.id ?? null
      return { jpeg: jpeg.toString('base64'), points: { width: region.width, height: region.height }, ...(region.window ? { subject: region.window.id } : {}) }
    } catch (error) {
      // The window may be gone: look it up afresh next time.
      this.listedAt = Number.NEGATIVE_INFINITY
      await this.mustBeReadable(true)
      // A bound window: say what happened to it, not what screencapture said.
      if (this.boundId) await this.resolve(true)
      throw error instanceof Error ? error : new Error(String(error))
    } finally {
      await this.deps.remove(this.file).catch(() => undefined)
    }
  }

  /**
   * Where the windows are, in some 16 KB: seen a second and a half after a screen is opened over 20 KB/s, where its key
   * frame takes nine (2026-12-27). Captured at the least size a viewer is given, whose stream the next picture is then
   * most often taken from.
   */
  async preview(): Promise<PixelFrame> {
    const frame = await this.capture({ maxSide: PREVIEW_FROM_SIDE })
    const small = await this.deps.encode(Buffer.from(frame.jpeg, 'base64'), null, PREVIEW_SIDE, PREVIEW_QUALITY)
    return { ...frame, jpeg: small.toString('base64') }
  }

  /**
   * The frame from the app's stream, when this is a display region it can
   * stream (a window keeps screencapture -l, which sees it under others); null
   * sends the capture to screencapture. A refusal is said once per reason and
   * the stream is left alone for streamRetryMs of it.
   */
  private async fromStream(region: Region, want?: CaptureWant): Promise<PixelFrame | null> {
    const stream = this.deps.stream
    const now = this.now()
    if (!stream || region.window || this.target.phoneScreen || now < this.streamAgainAt) {
      this.streaming = false
      return null
    }
    const points = { width: region.width, height: region.height }
    const maxSide = want?.maxSide ?? SCREEN_FRAME_MAX_SIDE
    const quality = want?.quality ?? SCREEN_STREAM_QUALITY
    const rect: PictureRegion = { x: region.x, y: region.y, width: region.width, height: region.height }
    const named = want?.named === true && stream.prove !== undefined && this.names.trusts(rect)
    // Another region, size or quality is another stream (and another seq): its last frame is no answer.
    const key = `${regionKey(rect)}@${maxSide}${named ? 'named' : `q${quality}`}`
    if (key !== this.streamKey) {
      this.streamKey = key
      this.streamJpeg = null
    }
    try {
      const answer = await stream({
        rect,
        maxSide,
        quality,
        since: this.streamJpeg === null ? 0 : this.streamSeq,
        ...(named ? { named } : {})
      })
      if (answer.same && this.streamJpeg !== null) {
        this.streaming = true
        this.capturedId = null
        return { jpeg: this.streamJpeg, points, ...(this.streamSize ? { size: this.streamSize } : {}) }
      }
      if (answer.same) throw new Error('the stream had no frame yet')
      if (answer.named && !(await this.provenByName(stream, rect, maxSide, answer.stream))) return this.fromStream(region, { ...want, maxSide, named: false })
      this.streamSeq = answer.seq
      this.streamSize = answer.named ? { width: answer.width, height: answer.height } : null
      this.streamJpeg = answer.named ? pictureName({ region: rect, maxSide, seq: answer.seq }) : answer.jpeg.toString('base64')
      this.streaming = true
      this.streamRefused = null
      this.capturedId = null
      return { jpeg: this.streamJpeg, points, ...(this.streamSize ? { size: this.streamSize } : {}) }
    } catch (error) {
      const reason = streamRefusal(error) ?? (error instanceof Error ? error.message : String(error))
      if (reason !== this.streamRefused) console.error(`The screen stream is off, screencapture instead: ${reason}`)
      this.streamRefused = reason
      this.streamAgainAt = this.now() + streamRetryMs(reason)
      this.streaming = false
      this.streamJpeg = null
      return null
    }
  }

  /**
   * Whether this stream's pictures may go by name: one is made both ways first (stream_held.go · prove), once for each
   * stream the app starts. Nobody may see a black or miscoloured screen before this does.
   */
  private async provenByName(stream: ScreenStreamer, rect: PictureRegion, maxSide: number, id: number): Promise<boolean> {
    if (this.proven === id) return true
    this.proven = null
    try {
      const { ok, db } = await stream.prove!({ rect, maxSide })
      if (ok) this.proven = id
      else this.names.refuse(rect, `by name its picture is ${db.toFixed(1)} dB from its JPEG`)
      return ok
    } catch (error) {
      if (streamRefusal(error)) throw error // the stream itself is refused: locked, ended
      this.names.refuse(rect, `its picture could not be made both ways (${error instanceof Error ? error.message : String(error)})`)
      return false
    }
  }

  viewerCame(): void {
    if (this.region) this.names.forgive(this.region)
  }

  get nameRefusals(): number {
    return this.region ? this.names.refusals(this.region) : 0
  }

  private get names(): NamedPictures {
    return this.deps.names ?? namedPictures
  }

  inputRefusal(): string | null {
    return this.deps.remote.inputRefusal()
  }

  async perform(gesture: Gesture, subject?: number): Promise<void> {
    const refusal = this.inputRefusal()
    if (refusal) throw new Error(refusal)
    await this.mustBeReadable()
    // A window card's input is checked against the window list AS IT IS NOW:
    // the card shows the window even when something covers it (captured by
    // id), but a click lands on whatever is on top and keys go to whatever
    // has focus. Read front to back, every time.
    const region = await this.resolve(this.target.kind === 'window')
    const aimedAt = subject ?? this.capturedId
    if (region.window && aimedAt !== null && region.window.id !== aimedAt) {
      throw new Error(`The '${this.target.name}' window has changed: take a screenshot first, it may be showing something else`)
    }
    const at = (x: number | string, y: number | string): { x: number; y: number } => ({
      x: region.x + clamp(Number(x), 0, region.width - 1),
      y: region.y + clamp(Number(y), 0, region.height - 1)
    })
    const p = gesture.params
    let op: MacOp
    switch (gesture.method) {
      case 'input.tap':
        op = { op: 'click', ...at(p.x, p.y), ...(p.button === 'right' ? { button: 'right' as const } : countOf(p.count)) }
        break
      case 'input.swipe': {
        const a = at(p.x1, p.y1)
        const b = at(p.x2, p.y2)
        op = { op: 'drag', x1: a.x, y1: a.y, x2: b.x, y2: b.y, ms: Math.round(Number(p.seconds) * 1000) }
        break
      }
      case 'input.scroll':
        op = { op: 'scroll', ...at(p.x, p.y), dx: Number(p.dx), dy: Number(p.dy) }
        break
      case 'input.key': {
        const code = macKeyCode(String(p.name))
        if (code === null) throw new Error(`no '${String(p.name)}' key on ${machineCopy('this Mac', process.platform)}`)
        const mods = typeof p.mods === 'string' && p.mods !== '' ? p.mods.split('+') : []
        if (mods.length === 0) op = { op: 'key', code }
        else if (p.mods === 'cmd') op = { op: 'key', code, cmd: true }
        else op = { op: 'key', code, flags: macKeyFlags(mods) }
        break
      }
      case 'input.type':
      case 'input.paste':
        op = { op: 'type', text: String(p.text) }
        break
    }
    if (region.window) this.confine(region.window, op)
    if (op.op === 'key' && p.ask === MENU_ASK) await this.menuGate(String(p.name), String(p.mods ?? ''))
    // The waits above can outlast Stop or the end of a phone screen.
    const late = this.inputRefusal()
    if (late) throw new Error(late)
    if (this.target.phoneScreen && !this.deps.phoneWindow?.(region.window ?? undefined)) throw new Error('This phone screen has ended.')
    await this.deps.hand().send(op)
  }

  /**
   * A LIVE DRAG: the button goes down behind every door a tap goes through
   * (the grant, the lock, the window list as it is now), and from then on the
   * pointer is the viewer's: its moves are placed in the region the press was
   * checked in, with no window list read again, and its release always lands,
   * so no button is left held on this Mac.
   */
  async pointer(call: PointerCall): Promise<void> {
    if (call.method === 'input.down') {
      await this.letGo()
      const refusal = this.inputRefusal()
      if (refusal) throw new Error(refusal)
      await this.mustBeReadable()
      const region = await this.resolve(this.target.kind === 'window')
      if (region.window && this.capturedId !== null && region.window.id !== this.capturedId) {
        throw new Error(`The '${this.target.name}' window has changed: take a screenshot first, it may be showing something else`)
      }
      const at = placeIn(region, call.params.x, call.params.y)
      const op: MacOp = { op: 'down', ...at, ...countOf(call.params.count) }
      if (region.window) this.confine(region.window, op)
      const late = this.inputRefusal()
      if (late) throw new Error(late)
      if (this.target.phoneScreen && !this.deps.phoneWindow?.(region.window ?? undefined)) throw new Error('This phone screen has ended.')
      await this.deps.hand().send(op)
      this.drag = { region, at }
      return
    }
    const drag = this.drag
    if (!drag) return
    // Control taken away mid-drag: the button comes up where the pointer was.
    if (call.method === 'input.up' || this.inputRefusal() !== null) {
      const at = call.method === 'input.up' ? placeIn(drag.region, call.params.x, call.params.y) : drag.at
      this.drag = null
      await this.deps.hand().send({ op: 'up', ...at })
      return
    }
    const at = placeIn(drag.region, call.params.x, call.params.y)
    this.drag = { region: drag.region, at }
    await this.deps.hand().send({ op: 'move', ...at })
  }

  /** Ends a live drag still in flight: the button up where the pointer last was. */
  private async letGo(): Promise<void> {
    const drag = this.drag
    if (!drag) return
    this.drag = null
    await this.deps.hand().send({ op: 'up', ...drag.at }).catch(() => undefined)
  }

  /**
   * A ⌘ shortcut whose menu item is greyed out does nothing, and an agent that
   * pressed it would go on as if it had saved. Asked of the front app's menu
   * bar, for an agent's key only (a viewer sees the menu for itself). A menu
   * that cannot be read proves nothing: the key goes.
   */
  private async menuGate(name: string, mods: string): Promise<void> {
    const ax = this.deps.ax
    const list = mods === '' ? [] : (mods.split('+') as KeyModifier[])
    const front = this.screens?.windows[0]
    if (!ax || !list.includes('cmd') || name.length !== 1 || front?.pid === undefined) return
    const hit = await ax.menu(front.pid, name, menuMask(list)).catch(() => null)
    if (hit?.found && hit.enabled === false) {
      const what = hit.title ? `'${hit.title}'` : 'Its menu item'
      throw Object.assign(new Error(`${what} is disabled in ${front.app}'s menu right now, so ${[...list, name].join('+')} was not sent`), { exitCode: EXIT_MENU_DISABLED })
    }
  }

  // MARK: elements

  /** The window an element tree is of: the card's own, or the front one on its part of the screen. */
  private treeWindow(region: Region): MacWindow {
    if (region.window) return region.window
    const front = (this.screens?.windows ?? []).find(
      (w) => w.x < region.x + region.width && w.x + w.width > region.x && w.y < region.y + region.height && w.y + w.height > region.y
    )
    if (!front) throw new Error('No window is on this part of the screen, so there are no elements to list: use screenshot and tap')
    return front
  }

  private axWindow(window: MacWindow): AxWindowRef {
    if (window.pid === undefined) throw new Error(`Cannot tell which app owns '${window.app}': use screenshot and tap`)
    return { pid: window.pid, windowId: window.id, bounds: { x: window.x, y: window.y, width: window.width, height: window.height } }
  }

  /** For `snapshot`: the window's controls, with refs, in the card's points. Read like a frame: the lock and Screen Recording first. */
  async elements(): Promise<ElementTree> {
    const ax = this.deps.ax
    if (!ax) throw new Error('This screen has no element list here: use screenshot and tap')
    // Read through the same grant that drives, so behind the same door: the switch, Accessibility.
    const refusal = this.inputRefusal()
    if (refusal) throw new Error(refusal)
    await this.mustBeReadable()
    const region = await this.resolve(true)
    const window = this.treeWindow(region)
    const tree = await ax.tree(this.axWindow(window)).catch((error: unknown) => {
      throw axSentence(error, window)
    })
    const view = formatAxTree(tree, window, region)
    const title = tree.title || window.title
    const where = region.window ? '' : ' (the front window on this screen)'
    return { header: `${window.app}${title ? ` — ${title}` : ''}${where}`, lines: view.lines, refs: view.refs, more: view.more, truncated: tree.truncated, subject: window.id }
  }

  /**
   * One element, acted on through accessibility: no pointer, no focus taken.
   * The window must still be the one the ref came from, and the element there
   * must still have the role it had. A control with no press of its own is
   * clicked at its middle by the pixel hand, which does move the pointer.
   */
  async actOnElement(ref: AxElementRef, action: ElementAction, value?: string): Promise<ElementOutcome> {
    const ax = this.deps.ax
    if (!ax) throw new Error('This screen has no element list here: use screenshot and tap')
    const refusal = this.inputRefusal()
    if (refusal) throw new Error(refusal)
    await this.mustBeReadable()
    const region = await this.resolve(true)
    if (region.window && region.window.id !== ref.windowId) {
      throw new Error(`The '${this.target.name}' window has changed since the snapshot: take a snapshot again`)
    }
    const window = (this.screens?.windows ?? []).find((w) => w.id === ref.windowId)
    if (!window) throw new Error('The window those refs came from is gone, minimised or on another Space: take a snapshot again')
    if (action.kind === 'fill' && ref.role === 'AXSecureTextField') {
      throw new Error('That is a password field: a password is for the person to type. Hand the card over with cookrew browser handoff')
    }
    const late = this.inputRefusal()
    if (late) throw new Error(late)
    const axAction = action.kind === 'click' ? 'press' : action.kind === 'fill' ? 'set' : action.kind === 'menu' ? 'menu' : 'named'
    const extra = action.kind === 'fill' ? { value: value ?? '' } : action.kind === 'action' ? { name: action.name } : {}
    const result = await ax.act(this.axWindow(window), ref, axAction, extra).catch((error: unknown) => {
      throw axSentence(error, window)
    })
    if (result.done) return { how: 'accessibility', ...(result.value !== undefined ? { value: result.value } : {}) }
    // No AXPress: a click at its middle, through everything a tap is checked against.
    if (!ref.box) throw new Error('That element cannot be pressed and is not on screen to click: scroll it into view and take a snapshot again')
    const middle = { x: ref.box.x + ref.box.width / 2, y: ref.box.y + ref.box.height / 2 }
    await this.perform({ method: 'input.tap', params: { x: Math.round(middle.x), y: Math.round(middle.y) } }, ref.windowId)
    return { how: 'pointer' }
  }

  /** Refuses an op that would land outside the card's window, in a sentence that says what is in the way. */
  private confine(window: MacWindow, op: MacOp): void {
    const windows = this.screens?.windows ?? []
    const name = window.title ? `${window.app} — ${window.title}` : window.app
    if (op.op === 'key' || op.op === 'type') {
      const front = windows[0]
      if (front && front.id !== window.id) {
        throw new Error(`'${name}' is not the front window, so keys would go to '${front.app}' — tap the card first to bring it forward`)
      }
      return
    }
    const point = op.op === 'drag' ? { x: op.x1, y: op.y1 } : op.op === 'ping' || op.op === 'unlock' ? null : { x: op.x, y: op.y }
    if (!point) return
    const top = windows.find((w) => point.x >= w.x && point.x < w.x + w.width && point.y >= w.y && point.y < w.y + w.height)
    if (top && top.id !== window.id) {
      throw new Error(`'${name}' is covered there by '${top.app}' — bring '${window.app}' to the front first`)
    }
  }

  title(): string {
    const w = this.region?.window
    if (w) return w.title ? `${w.app} — ${w.title}` : w.app
    return this.target.kind === 'screen' ? `Display ${this.target.name}` : this.target.name
  }

  /** For `status`: what stands in the way, with no frame taken. */
  async probe(): Promise<void> {
    await this.mustBeReadable()
    await this.resolve(true)
  }

  /** Which window this is stays; where it was does not. */
  rest(): void {
    this.region = null
    this.screens = null
    this.listedAt = Number.NEGATIVE_INFINITY
    // The app stops a stream nobody asks for (stream.go · StreamIdle): the next look starts one afresh.
    this.streamJpeg = null
    this.streaming = false
  }

  async close(): Promise<void> {
    await this.letGo()
    await this.deps.remove(this.file).catch(() => undefined)
  }
}

/** A point of the frame, as the screen's own point inside a region. */
const placeIn = (region: { x: number; y: number; width: number; height: number }, x: number, y: number): { x: number; y: number } => ({
  x: region.x + clamp(Number(x), 0, region.width - 1),
  y: region.y + clamp(Number(y), 0, region.height - 1)
})

/** Which click of a row a press is, when the viewer's mouse said so: the second or the third. */
const countOf = (count: unknown): { count?: number } => (count === 2 || count === 3 ? { count } : {})

const clamp = (n: number, lo: number, hi: number): number => (Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : lo)

/** The accessibility reader's refusal, in words an agent can act on. */
function axSentence(error: unknown, window: MacWindow): Error {
  if (!(error instanceof AxError)) return error instanceof Error ? error : new Error(String(error))
  switch (error.code) {
    case 'locked':
      return new Error('The screen is locked: nothing on it can be read or pressed')
    case 'stale':
      return new Error('That element has changed since the snapshot: take a snapshot again')
    case 'nowindow':
      return new Error(`'${window.app}' does not show this window to accessibility (${error.message}): use screenshot and tap`)
    case 'noaction':
    case 'refused':
      return new Error(`That element: ${error.message}`)
    default:
      return new Error(error.message)
  }
}

/** The real screencapture, file I/O and tmp dir. */
export const screenCaptureRunner = (args: readonly string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile('/usr/sbin/screencapture', [...args], { timeout: 8000 }, (error, _stdout, stderr) => {
      if (error) return reject(new Error(`screencapture: ${String(stderr).trim() || error.message}`))
      resolve()
    })
  })

export const screenFiles = {
  read: (file: string): Promise<Buffer> => readFile(file),
  remove: (file: string): Promise<void> => rm(file, { force: true })
}
