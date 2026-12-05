/**
 * A NEW AGENT, MADE ON A MACHINE FROM THE CONSOLE'S DEVICES LEVEL (owner
 * 2026-12-05: the console's Devices works as the desktop's, the prompt box
 * included). The desktop's box makes one in its active workspace
 * (zoom/make-card.ts · makeAgent → POST /api/terminals); the console holds no
 * machine in scope there, so it names the machine and the workspace, and the
 * workspace rides as the device's seat (mobile-api.ts · deviceSeat): the
 * machine's own window stays where it is.
 *
 * Two fixed calls and nothing near them, on the page's own relay line
 * (relay-machine-call.ts), which already holds the owner's key to that machine
 * (it draws the whole app once a machine is entered). The machine-to-machine
 * list (shared/remote-machine-calls.ts) is not widened by them.
 *
 * Console-safe: no import that reaches the app (tests/console-first-load.test.ts).
 */

/** The preset list's read: the harnesses a new agent can take there. */
export const PRESETS_ROUTE = 'api/presets'

const ID = /^[A-Za-z0-9_-]{1,128}$/
const NAME_MAX = 120
const PRESET_MAX = 80
/** As long as a first task the desktop's box takes in one go. */
export const PROMPT_MAX = 16_000

export interface NewAgentChoice {
  /** A stand-in read off the prompt; the machine names the card once it answers (autoName). */
  readonly name: string
  readonly preset: string
  readonly prompt: string
}

export interface NewAgentCall {
  readonly route: string
  readonly body: {
    readonly name: string
    readonly preset: string
    readonly prompt: string
    readonly autoName: true
    readonly orch: false
    readonly position: { readonly x: number; readonly y: number }
  }
}

/** The one route and body that make it, or null for anything that is not one. */
export function newAgentCall(workspaceId: string, choice: NewAgentChoice): NewAgentCall | null {
  if (!ID.test(workspaceId)) return null
  const name = choice.name.trim().slice(0, NAME_MAX)
  const preset = choice.preset.trim()
  const prompt = choice.prompt.trim()
  if (!name || !preset || preset.length > PRESET_MAX || !prompt || prompt.length > PROMPT_MAX) return null
  return {
    route: `api/terminals?seat=${workspaceId}`,
    // Placed at the origin: the zoom reads no positions, and the machine's own box does the same for a first card.
    body: { name, preset, prompt, autoName: true, orch: false, position: { x: 0, y: 0 } }
  }
}

/** The preset names a machine offers, from its list's answer; [] for anything else. */
export function presetNamesOf(body: unknown): string[] {
  if (!Array.isArray(body)) return []
  const names = body.flatMap((one) => (typeof one === 'object' && one !== null && typeof (one as { name?: unknown }).name === 'string' ? [(one as { name: string }).name] : []))
  return [...new Set(names.filter((name) => name.length > 0 && name.length <= PRESET_MAX))]
}
