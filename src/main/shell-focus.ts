import type { FieldMode } from './page-fields'
import type { ShellApp } from './windows-input'

/**
 * WHAT HAS THIS MAC'S KEYBOARD FOCUS, ASKED OF THE MYGO APP (native/core/shell/focus.go).
 *
 * A browser card's page says where its text fields are (page-fields.ts), and a
 * phone raises its keyboard on a tap there. A screen card has no page: this
 * process has no Accessibility of its own, the app does (remote control
 * already needs it), so the app says what has the focus. T4: without it a tap
 * on a Mac's text field never raised the phone's keyboard.
 */

/** The focused element, in GLOBAL screen points (the space screencapture -R and CGEvent speak). */
export interface MacFocus {
  readonly editable: boolean
  readonly mode: FieldMode
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
}

export type MacFocusReader = () => Promise<MacFocus | null>

type Ask = (channel: string, args: readonly unknown[]) => Promise<unknown>

const MODES: readonly FieldMode[] = ['text', 'numeric', 'decimal', 'tel', 'email', 'url', 'search', 'password']

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

/** The app's answer, held to its shape; anything else is no focus. */
export function macFocusOf(answer: unknown): MacFocus | null {
  if (!answer || typeof answer !== 'object') return null
  const a = answer as Record<string, unknown>
  const mode = MODES.includes(a.mode as FieldMode) ? (a.mode as FieldMode) : 'text'
  const r = a.rect && typeof a.rect === 'object' ? (a.rect as Record<string, unknown>) : null
  const rect =
    r && finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width > 0 && r.height > 0
      ? { x: r.x, y: r.y, width: r.width, height: r.height }
      : null
  return { editable: a.editable === true, mode, rect }
}

export function createShellFocusReader(ask: Ask): MacFocusReader {
  return async () => macFocusOf(await ask('$shell:focus', []))
}

/** The app's focus reader when this process is cookrewd under the native app on a Mac; null otherwise. */
export function shellFocusReaderFor(shell: ShellApp, platform: NodeJS.Platform = process.platform): MacFocusReader | null {
  if (platform !== 'darwin' || shell.nativeShell !== true || typeof shell.shellAsk !== 'function') return null
  const ask = shell.shellAsk as Ask
  return createShellFocusReader((channel, args) => ask.call(shell, channel, args))
}
