import { registerScopeState } from './machine-scope'
import { useEffect, useMemo, useState } from 'react'
import { HOLD_VERB, isUseSignal, useFraction, type UsePoint, type UseSignal } from '../../shared/use-signal'
import { cookrew } from './api'
import { useBusyAgents } from './activity-thumb-store'

/**
 * THE AGENTS' CURSORS OVER A CARD (the owner's sketch: several agents at
 * work on one page are several cursors moving on it; idle, each goes home).
 *
 * One feed for the whole app, fed by the bridge (IPC on the desktop, the
 * /api/events stream on a phone), and one small list per card. A cursor is
 * an agent's LAST point on that card: a new action moves it there (the view
 * animates the move), a pointless action (a key, typing) keeps it where it
 * was and pulses it, and after a while with nothing it RETURNS — it heads for
 * the corner the agent's pet lives in and fades, which is the "back to the
 * agent" the sketch draws. Pure where it decides, so it is tested as data.
 */

export const CURSOR_IDLE_MS = 2600
export const CURSOR_RETURN_MS = 700

export interface CardCursor {
  readonly agent: string
  /** Where it is, as fractions of the card's screen (0..1). */
  readonly at: UsePoint
  readonly verb: string
  /** The last action's time — a change here is a pulse. */
  readonly actedAt: number
  /** Set once idle: heading home, gone after CURSOR_RETURN_MS. */
  readonly returningSince: number | null
  /** Parked on the TODO line its agent holds (withHolds): stays while the agent runs. */
  readonly parked?: boolean
  /** The held line's words (its data-use-label), what the chip says when parked. */
  readonly label?: string
  /** The held line's box, as fractions of the card's screen. */
  readonly box?: FracBox | null
}

export interface FracBox {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/**
 * A LINE AN AGENT HOLDS ON A TODO BOARD (the daemon's board-holds.ts, owner
 * 12-07 13:43: a cursor stays on its line while the agent runs). Said again
 * every 10 s; a hold not said for HOLD_STALE_MS is not believed, and one with
 * no point is a release. The desktop parks the same way (native/app/agent_cursors.go ·
 * cursorsWithHolds); here the console and the phone do too.
 */
export interface HeldLine {
  readonly agent: string
  readonly at: UsePoint
  readonly box: FracBox | null
  readonly label: string
  readonly saidAt: number
}

export const HOLD_STALE_MS = 30_000

/** Where a cursor with no point yet appears: the pet corner, so its first move reads as leaving the agent. */
export const HOME: UsePoint = { x: 1, y: 1 }

export function admitUse(list: readonly CardCursor[], signal: UseSignal): CardCursor[] {
  const point = useFraction(signal)
  const prev = list.find((c) => c.agent === signal.agent)
  const at = point ?? (prev && prev.returningSince === null ? prev.at : { x: 0.5, y: 0.5 })
  const next: CardCursor = { agent: signal.agent, at, verb: signal.verb, actedAt: signal.at, returningSince: null }
  return [...list.filter((c) => c.agent !== signal.agent), next]
}

/** A hold said (or released, with no point) as the card's holds now. */
export function admitHold(list: readonly HeldLine[], signal: UseSignal, now: number): HeldLine[] {
  const rest = list.filter((h) => h.agent !== signal.agent)
  const at = useFraction(signal)
  const vp = signal.viewport
  if (!at || !vp || vp.width <= 0 || vp.height <= 0) return rest
  const b = signal.box
  const box = b ? { x: b.x / vp.width, y: b.y / vp.height, w: b.width / vp.width, h: b.height / vp.height } : null
  return [...rest, { agent: signal.agent, at, box, label: signal.label ?? '', saidAt: now }]
}

/**
 * The cursors as drawn, a board's holds read in: an agent acting now is where
 * it acts; otherwise, while it runs (thinking or waiting), it is parked on the
 * line it holds, made for it when it has not acted here since this page opened.
 * An agent at rest, or holding nothing, is not parked.
 */
export function withHolds(cursors: readonly CardCursor[], holds: readonly HeldLine[], running: ReadonlySet<string>, now: number): readonly CardCursor[] {
  if (holds.length === 0) return cursors
  const parkedOn = (agent: string): CardCursor | null => {
    const h = holds.find((x) => x.agent === agent)
    if (!h || now - h.saidAt >= HOLD_STALE_MS || !running.has(agent)) return null
    return { agent, at: h.at, verb: HOLD_VERB, actedAt: 0, returningSince: null, parked: true, label: h.label, box: h.box }
  }
  const out: CardCursor[] = []
  for (const c of cursors) out.push(c.returningSince === null ? c : (parkedOn(c.agent) ?? c))
  for (const h of holds) {
    if (out.some((c) => c.agent === h.agent)) continue
    const parked = parkedOn(h.agent)
    if (parked) out.push(parked)
  }
  return out
}

/** Idle cursors start home; cursors home long enough are gone. Returns the same array when nothing changed. */
export function ageCursors(list: readonly CardCursor[], now: number): readonly CardCursor[] {
  let changed = false
  const out: CardCursor[] = []
  for (const c of list) {
    if (c.returningSince !== null) {
      if (now - c.returningSince >= CURSOR_RETURN_MS) {
        changed = true
        continue
      }
      out.push(c)
    } else if (now - c.actedAt >= CURSOR_IDLE_MS) {
      changed = true
      out.push({ ...c, at: HOME, returningSince: now })
    } else out.push(c)
  }
  return changed ? out : list
}

type Listener = (signal: UseSignal) => void
const listeners = new Set<Listener>()
let connected: (() => void) | null = null

// Subscribed on ONE machine's stream. Let go of, so the next card to mount
// subscribes on the stream of the machine then in scope.
registerScopeState('use cursors', () => {
  connected?.()
  connected = null
})

function connect(): void {
  if (connected) return
  const bridge = cookrew() as { onUseSignal?: (cb: (signal: unknown) => void) => () => void }
  if (!bridge.onUseSignal) return
  connected = bridge.onUseSignal((raw) => {
    if (!isUseSignal(raw)) return
    for (const listener of listeners) listener(raw)
  })
}

/** The cursors over one card, live. Cards that never see an action cost one listener and no timer. */
export function useCardCursors(card: string): readonly CardCursor[] {
  const [cursors, setCursors] = useState<readonly CardCursor[]>([])
  const [holds, setHolds] = useState<readonly HeldLine[]>([])
  const [now, setNow] = useState(() => Date.now())
  const busy = useBusyAgents()
  useEffect(() => {
    connect()
    const listener: Listener = (signal) => {
      if (signal.card !== card) return
      // Stamped on arrival, not by the sender's clock: the phone's and the
      // Mac's clocks need not agree, and ageing compares with this one.
      if (signal.verb === HOLD_VERB) setHolds((list) => admitHold(list, signal, Date.now()))
      else setCursors((list) => admitUse(list, { ...signal, at: Date.now() }))
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [card])
  const active = cursors.length > 0
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setCursors((list) => ageCursors(list, Date.now())), 200)
    return () => clearInterval(timer)
  }, [active])
  // A hold not said again goes stale: looked at once a second while there are any.
  const holding = holds.length > 0
  useEffect(() => {
    if (!holding) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [holding])
  const running = useMemo(() => new Set(busy), [busy])
  return useMemo(() => withHolds(cursors, holds, running, now), [cursors, holds, running, now])
}
