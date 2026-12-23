import type { CardControl, RemoteState } from './remote-access'
import type { Use } from './use-url'

/**
 * WHAT A USE LOOKS LIKE WHILE IT HAPPENS.
 *
 * The owner's picture: when an agent acts on a resource, its cursor leaves
 * the agent (the pet) and moves over the screen it is acting on; idle, it
 * goes back. Two sources feed that:
 *
 *   A UseSignal, minted by Cookrew itself when an agent drives a card through
 *   `cookrew browser` (headless-browser-command.ts). It knows the card and,
 *   for a pointed action, the point in the card's viewport — so the cursor
 *   lands where the click landed.
 *
 *   useOfToolCall, for uses Cookrew does not carry: a Chrome MCP, a
 *   computer-use tool, `adb`, a serial console, a flasher. Those never touch
 *   a card, so there is no point — only "agent X is using a phone right now",
 *   which the pet shows on itself. That is the honest fidelity of an action
 *   Cookrew only reads about in the transcript.
 */

export interface UsePoint {
  readonly x: number
  readonly y: number
}

export interface UseSignal {
  /** The acting terminal's node id. */
  readonly agent: string
  /** The browser card acted on. */
  readonly card: string
  readonly use: Use
  /** tap, type, key, scroll, navigate, screenshot, click, fill… */
  readonly verb: string
  /** In the card's viewport points; null for an action with no place (a key, a navigate). */
  readonly point: UsePoint | null
  /** The viewport the point is in, so a viewer of any size can place it. */
  readonly viewport: { readonly width: number; readonly height: number } | null
  /**
   * The element a DOM action landed on, in the same viewport points as point,
   * so a viewer can outline exactly what was clicked or filled. Absent from
   * daemons before it, and for an action with no element.
   */
  readonly box?: UseBox | null
  /** That element in a few words (`input#act-L3 "Name: claim"`), at most LABEL_MAX characters. */
  readonly label?: string | null
  /**
   * The page named what the action holds (`[data-use-target]` with its
   * `data-use-label`, e.g. a TODO's row): box and label are that thing, and a
   * viewer keeps the cursor parked on it while the agent is still at work.
   */
  readonly own?: boolean
  /**
   * The TODO board's id of the row held (its data-line, "L5"), on a hold
   * (HOLD_VERB): a viewer finds that row by it, never by its label, which the
   * page and LABEL_MAX cut differently.
   */
  readonly line?: string | null
  readonly at: number
}

export interface UseBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export const LABEL_MAX = 60

/**
 * Not an action: the TODO board's word that this agent holds this row (the
 * daemon's board-holds.ts), or, with no point, that it holds nothing on the
 * card any more. A viewer parks the agent's cursor there while the agent runs;
 * one that draws only actions ignores it.
 */
export const HOLD_VERB = 'hold'

/** A card's device, as the cast tells its viewers (`{t: 'status'}`). */
export interface UseStatus {
  /** resting: no session, nothing captured or held; a viewer or a screenshot reconnects. */
  readonly state: 'connecting' | 'live' | 'offline' | 'resting'
  /** Why it is offline, in a sentence the owner can act on. */
  readonly message: string | null
  readonly use: Exclude<Use, 'browser'>
  /** Whether this card takes input from a viewer at all. */
  readonly input: boolean
  /** What this card was bound to has gone for good: it will not come back, so the viewer offers something else. */
  readonly gone?: 'window'
  /** A computer's screen: where it stands, for the card to say in full (shared/remote-access.ts). */
  readonly remote?: RemoteState
  /** What this viewer may do with this card. Its own: main fills it in per viewer. */
  readonly control?: CardControl
}

const USES: readonly Use[] = ['browser', 'computer', 'phone', 'hardware']
const VERB = /^[a-z][a-z-]{0,23}$/
const LINE_ID = /^[A-Za-z0-9_-]{1,32}$/

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function isUseSignal(value: unknown): value is UseSignal {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  if (typeof s.agent !== 'string' || s.agent.length === 0 || s.agent.length > 128) return false
  if (typeof s.card !== 'string' || s.card.length === 0 || s.card.length > 128) return false
  if (!USES.includes(s.use as Use)) return false
  if (typeof s.verb !== 'string' || !VERB.test(s.verb)) return false
  if (!finite(s.at)) return false
  if (s.point !== null) {
    const p = s.point as Record<string, unknown> | undefined
    if (!p || !finite(p.x) || !finite(p.y)) return false
  }
  if (s.viewport !== null) {
    const v = s.viewport as Record<string, unknown> | undefined
    if (!v || !finite(v.width) || !finite(v.height) || v.width <= 0 || v.height <= 0) return false
  }
  if (s.box !== undefined && s.box !== null) {
    const b = s.box as Record<string, unknown>
    if (typeof b !== 'object' || !finite(b.x) || !finite(b.y) || !finite(b.width) || !finite(b.height) || b.width < 0 || b.height < 0) return false
  }
  if (s.label !== undefined && s.label !== null && (typeof s.label !== 'string' || s.label.length > LABEL_MAX)) return false
  if (s.line !== undefined && s.line !== null && (typeof s.line !== 'string' || !LINE_ID.test(s.line))) return false
  return true
}

