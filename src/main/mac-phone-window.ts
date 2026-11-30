import { execFile } from 'node:child_process'
import { windowAppName, type Roi } from '../shared/use-url'
import type { MacScreens, MacWindow } from './mac-bridge'
import type { PhoneWindow } from './phone-window-session'

const WINDOW_OPERATION_MS = 10_000
const COULD_NOT_FIT = 'macOS could not fit this window to your phone. Try another window or share it at its current size.'

const argsOf = ({ x, y, width, height }: Roi): readonly string[] => [x, y, width, height].map(String)
const centerOn = (window: Roi, display: Roi): boolean => {
  const x = window.x + window.width / 2
  const y = window.y + window.height / 2
  return x >= display.x && x < display.x + display.width && y >= display.y && y < display.y + display.height
}

const sameApp = (a: string, b: string): boolean => windowAppName(a).toLowerCase() === windowAppName(b).toLowerCase()

function moveWindow(binary: string, op: 'move' | 'restore', window: MacWindow, expected: Roi, destination: Roi): Promise<Roi> {
  const args = [op, String(window.pid), String(window.id), ...argsOf(expected), ...argsOf(destination)]
  return new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: WINDOW_OPERATION_MS, maxBuffer: 4_096 }, (error, stdout) => {
      if (error) return reject(new Error(COULD_NOT_FIT))
      try {
        const frame = JSON.parse(stdout) as Partial<Roi>
        if (![frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) ||
            (frame.width ?? 0) <= 0 || (frame.height ?? 0) <= 0) throw new Error(COULD_NOT_FIT)
        resolve(frame as Roi)
      } catch {
        reject(new Error(COULD_NOT_FIT))
      }
    })
  })
}

/**
 * The helper rolls back its own failed move, unless it was stopped mid-way (its
 * deadline). Then the window may stand half moved: put it back from where it is.
 */
async function putBackAfterFailedMove(binary: string, list: () => Promise<MacScreens>, window: MacWindow, app: string): Promise<void> {
  const now = (await list()).windows.find((one) => one.id === window.id && one.pid === window.pid && sameApp(one.app, app))
  if (!now) return
  const unchanged = now.x === window.x && now.y === window.y && now.width === window.width && now.height === window.height
  if (!unchanged) await moveWindow(binary, 'restore', window, now, window)
}

/** Resolve from the current WindowServer list, never client-supplied geometry. */
export async function macPhoneWindow(binary: string, list: () => Promise<MacScreens>, id: number, app: string, selfPid: number): Promise<PhoneWindow> {
  const { windows } = await list()
  const window = windows.find((row) => row.id === id && sameApp(row.app, app))
  if (!window?.pid || window.pid === selfPid) throw new Error('That window is no longer available. Pick another one.')
  const pid = window.pid
  return {
    pid,
    async moveTo(display) {
      // Reserve room for the Mac menu bar. Capture still follows the window, not the desktop.
      const inset = 32
      const destination = { x: display.x, y: display.y + inset, width: display.width, height: display.height - inset }
      let moved: Roi
      try {
        moved = await moveWindow(binary, 'move', window, window, destination)
      } catch (error) {
        await putBackAfterFailedMove(binary, list, window, app).catch(() => undefined)
        throw error
      }
      return async () => {
        // A user may resize the window on the phone. Restore its original frame,
        // but don't undo a local move onto another display or touch a recycled ID.
        const screens = await list()
        const held = screens.displays.find((one) => one.id === display.id)
        const same = screens.windows.find((one) => one.id === id && one.pid === pid && sameApp(one.app, app))
        if (!held) return
        // Minimised or on another Space: it left the on-screen list but kept the frame it was given.
        if (!same) return void (await moveWindow(binary, 'restore', window, moved, window))
        if (!centerOn(same, held)) return
        await moveWindow(binary, 'restore', window, same, window)
      }
    }
  }
}
