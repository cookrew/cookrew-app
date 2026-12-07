import type { Gesture, ScreenPoints } from './vphone-input'
import { WINDOWS_NO_HAND } from '../shared/remote-access'
import { MAX_TYPE_CHARS } from './linux-input'

/**
 * THIS WINDOWS PC'S HAND, UNDER MYGO: THE APP'S OWN SendInput.
 *
 * A Mac's hand is an osascript helper this process starts (mac-bridge.ts), a
 * Linux box's is xdotool (linux-input.ts). On Windows the hand is the app's:
 * cookrewd asks it across the owner link (`$shell:input`, native/core/shell),
 * and the app maps the gesture onto the monitor and sends it (native/core/desk),
 * in the session the user sees. Only the MyGo build has it: the Electron build
 * of Windows has no remote desktop at all, and gets no hand here (windowsHandFor).
 *
 * WHAT GOES ACROSS is the closed vocabulary itself (vphone-input.ts) with the
 * display the last frame was of and that frame's size, so the app lays the
 * point on the monitor's own pixels: the same ratio rule as the other hands.
 *
 * WHAT COMES BACK is a sentence when Windows would have dropped the input
 * without a word: the session is locked (the lock screen, a UAC prompt), or the
 * window there runs as administrator (UIPI). The card shows it as it is.
 *
 * TEXT GOES A PIECE AT A TIME, as on Linux: `stopped` is asked between pieces,
 * so Stop, or the switch going off, cuts a long paste short.
 */

/** One ask of the app's hands (electron-shim.ts · app.shellAsk). */
export type ShellAsk = (channel: string, args: readonly unknown[]) => Promise<unknown>

const TYPE_PIECE_CHARS = 400

export interface WindowsSession {
  readonly locked: boolean
}

export interface WindowsHandDeps {
  readonly ask: ShellAsk
}

export interface WindowsHand {
  /** Why this PC cannot take input at all; null when it can. */
  refusal(): string | null
  /**
   * One gesture onto a display, in the points of the frame shown of it. One
   * gesture at a time across every card (two cards' drags must not cross).
   */
  send(display: string, frame: ScreenPoints, gesture: Gesture, stopped?: () => string | null): Promise<void>
  /** Whether the user's desktop is the one taking input. */
  session(): Promise<WindowsSession>
}

/** The shim's words for an app that is not there to answer (electron-shim.ts · askShell, owner-link.ts · ask). */
const NO_APP = /is not there to answer|answers no asks|did not answer|link (is )?closed/

/** A refusal off the app, as the viewer should read it. */
function said(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  return new Error(NO_APP.test(message) ? WINDOWS_NO_HAND : message)
}

/** Text in pieces, by code point, so a piece never ends in half a character. */
export function typePieces(text: string): string[] {
  const chars = Array.from(text)
  if (chars.length > MAX_TYPE_CHARS) throw new Error(`That is too long to type here: ${chars.length} characters, and at most ${MAX_TYPE_CHARS} go at once`)
  const pieces: string[] = []
  for (let start = 0; start < chars.length; start += TYPE_PIECE_CHARS) pieces.push(chars.slice(start, start + TYPE_PIECE_CHARS).join(''))
  return pieces
}

export function createWindowsHand(deps: WindowsHandDeps): WindowsHand {
  let queue: Promise<void> = Promise.resolve()
  const ask = async (args: Record<string, unknown>): Promise<unknown> => {
    try {
      return await deps.ask('$shell:input', [args])
    } catch (error) {
      throw said(error)
    }
  }
  const one = (display: string, frame: ScreenPoints, gesture: Gesture): Promise<unknown> =>
    ask({ op: 'gesture', display, frame: { width: frame.width, height: frame.height }, gesture: { method: gesture.method, params: gesture.params } })
  const run = async (display: string, frame: ScreenPoints, gesture: Gesture, stopped: () => string | null): Promise<void> => {
    const typing = gesture.method === 'input.type' || gesture.method === 'input.paste'
    const steps = typing ? typePieces(String(gesture.params.text ?? '')).map((text): Gesture => ({ method: gesture.method, params: { text } })) : [gesture]
    for (const step of steps) {
      const cut = stopped()
      if (cut) throw new Error(cut)
      await one(display, frame, step)
    }
  }
  return {
    // The hand is the app's, and the app is this daemon's owner: there is no tool or grant to be missing.
    refusal: () => null,
    send(display, frame, gesture, stopped = () => null) {
      const turn = queue.then(() => run(display, frame, gesture, stopped))
      queue = turn.then(
        () => undefined,
        () => undefined
      )
      return turn
    },
    async session() {
      const answer = (await ask({ op: 'state' })) as { locked?: unknown } | null
      return { locked: answer?.locked === true }
    }
  }
}

/** What main can see of the shim's app (electron-shim.ts · DaemonApp); Electron's own app has neither. */
export interface ShellApp {
  readonly nativeShell?: unknown
  readonly shellAsk?: unknown
}

/**
 * This PC's hand, when this process is cookrewd under the MyGo app on Windows
 * (its owner the native shell, which answers asks); null anywhere else, the
 * Electron build of Windows included, which keeps having no remote desktop.
 */
export function windowsHandFor(platform: NodeJS.Platform, shell: ShellApp): WindowsHand | null {
  if (platform !== 'win32' || shell.nativeShell !== true || typeof shell.shellAsk !== 'function') return null
  const ask = shell.shellAsk as ShellAsk
  return createWindowsHand({ ask: (channel, args) => ask.call(shell, channel, args) })
}
