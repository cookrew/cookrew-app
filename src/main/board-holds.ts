/**
 * THE TODO BOARD'S HOLDS, AS ITS AGENTS' CURSORS (owner 12-07 13:43: "agent
 * cursors也没有持续出现在todo board"). A cursor came only from a use signal,
 * sent when an agent acts on the page: one fill to claim a line, then half an
 * hour of work elsewhere, and the cursor had left. The board knows who holds
 * what, so the daemon says it:
 *
 *   every BOARD_HOLDS_EVERY_MS, each board card whose Chrome is running is
 *   measured (MEASURE_HOLDS): every claimed row, its box, its Who cell. Each
 *   holder of this workspace becomes one `hold` signal (shared/use-signal.ts ·
 *   HOLD_VERB) on the use bus, so the desktop, the console and the phone all
 *   park that agent's cursor on its line while the agent runs
 *   (native/app/agent_cursors.go · board holds). A signal goes when a hold
 *   moves or begins; a hold that ended goes as one with no point (released);
 *   and every BOARD_HOLDS_REFRESH_MS all of them go again, for a viewer that
 *   (re)connected since.
 *
 * Nothing here starts a Chrome or writes to the board. The names on the board
 * are mapped to cards as the page maps them (index.ts · boardAgentIds): a name
 * two cards share holds no cursor.
 */

import { HOLD_VERB, LABEL_MAX, type UseSignal } from '../shared/use-signal'

export const BOARD_HOLDS_EVERY_MS = 1500
export const BOARD_HOLDS_REFRESH_MS = 10_000

export interface BoardCard {
  readonly card: string
  readonly workspaceId: string
}

export interface BoardHoldsDeps {
  /** The board cards whose Chrome is running now. */
  readonly boards: () => readonly BoardCard[]
  /** MEASURE_HOLDS run in the card's page; null when it has no page running. */
  readonly measure: (card: string, script: string) => Promise<unknown> | null
  /** A workspace's agent cards by the names the board gives them; a name two cards share is not in it. */
  readonly agentsOf: (workspaceId: string) => ReadonlyMap<string, string>
  readonly emit: (signal: UseSignal) => void
  readonly now?: () => number
}

/** Every claimed row of the board page (note-site/page.html · row): who, which, where. */
export const MEASURE_HOLDS = `(() => {
  const rows = [...document.querySelectorAll('[data-use-target][data-claim]')].filter((r) => r.dataset.claim && r.getClientRects().length)
  return { viewport: { width: innerWidth, height: innerHeight }, holds: rows.map((r) => {
    const b = r.getBoundingClientRect()
    const w = (r.querySelector('.c-who') || r).getBoundingClientRect()
    return { claim: r.dataset.claim, line: r.dataset.line || '', label: r.dataset.useLabel || '', child: !!r.dataset.parent,
      box: { x: b.x, y: b.y, width: b.width, height: b.height }, point: { x: w.x + Math.min(w.width, 10), y: w.y + w.height / 2 } }
  }) }
})()`

interface Box { x: number; y: number; width: number; height: number }
interface Measured {
  readonly viewport: { width: number; height: number }
  readonly holds: readonly { claim: string; line: string | null; label: string; child: boolean; box: Box; point: { x: number; y: number } }[]
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isBox = (v: unknown): v is Box => {
  const b = v as Box | null
  return !!b && num(b.x) && num(b.y) && num(b.width) && num(b.height) && b.width >= 0 && b.height >= 0
}

/** The page's answer, or null when it is not one. */
export function readMeasured(raw: unknown): Measured | null {
  const m = raw as { viewport?: { width?: unknown; height?: unknown }; holds?: unknown } | null
  if (!m || !num(m.viewport?.width) || !num(m.viewport?.height) || m.viewport.width <= 0 || m.viewport.height <= 0 || !Array.isArray(m.holds)) return null
  const holds: Measured['holds'][number][] = []
  for (const h of m.holds as Record<string, unknown>[]) {
    const p = h?.point as { x?: unknown; y?: unknown } | undefined
    if (typeof h?.claim !== 'string' || !h.claim || typeof h.label !== 'string' || !isBox(h.box) || !num(p?.x) || !num(p?.y)) continue
    const line = typeof h.line === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(h.line) ? h.line : null
    holds.push({ claim: h.claim, line, label: h.label.slice(0, LABEL_MAX), child: h.child === true, box: h.box, point: { x: p.x, y: p.y } })
  }
  return { viewport: { width: m.viewport.width, height: m.viewport.height }, holds }
}

/** One line per holder: the child it works on before the top line it split. */
function onePerHolder(holds: Measured['holds']): Measured['holds'] {
  const by = new Map<string, Measured['holds'][number]>()
  for (const h of holds) {
    const had = by.get(h.claim)
    if (!had || (h.child && !had.child)) by.set(h.claim, h)
  }
  return [...by.values()]
}

const keyOf = (s: UseSignal): string => JSON.stringify([s.point, s.viewport, s.box, s.label, s.line])

const NO_AGENTS: ReadonlyMap<string, string> = new Map()

export class BoardHolds {
  /** card → agent → its hold as last said. */
  private readonly said = new Map<string, Map<string, string>>()
  private lastFull = -Infinity
  private busy = false

  constructor(private readonly deps: BoardHoldsDeps) {}

  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const now = (this.deps.now ?? Date.now)()
      const full = now - this.lastFull >= BOARD_HOLDS_REFRESH_MS
      if (full) this.lastFull = now
      const seen = new Set<string>()
      for (const { card, workspaceId } of this.deps.boards()) {
        seen.add(card)
        const pending = this.deps.measure(card, MEASURE_HOLDS)
        if (!pending) {
          this.release(card, now)
          continue
        }
        const measured = readMeasured(await pending.catch(() => null))
        if (!measured) continue // a read that failed keeps what was said
        const next = new Map<string, UseSignal>()
        const holders = onePerHolder(measured.holds)
        // Named once for the card, not once for each holder: naming goes through every card of the workspace.
        const agents = holders.length > 0 ? this.deps.agentsOf(workspaceId) : NO_AGENTS
        for (const h of holders) {
          const agent = agents.get(h.claim)
          if (!agent || next.has(agent)) continue
          next.set(agent, { agent, card, use: 'browser', verb: HOLD_VERB, point: h.point, viewport: measured.viewport, box: h.box, label: h.label, line: h.line, own: true, at: now })
        }
        const before = this.said.get(card) ?? new Map<string, string>()
        for (const [agent, signal] of next) if (full || before.get(agent) !== keyOf(signal)) this.deps.emit(signal)
        for (const agent of before.keys()) if (!next.has(agent)) this.deps.emit(released(agent, card, now))
        this.said.set(card, new Map([...next].map(([agent, signal]) => [agent, keyOf(signal)])))
      }
      for (const card of [...this.said.keys()]) if (!seen.has(card)) this.release(card, now)
    } finally {
      this.busy = false
    }
  }

  /** The card is gone or its page stopped: every hold said on it ends. */
  private release(card: string, now: number): void {
    for (const agent of this.said.get(card)?.keys() ?? []) this.deps.emit(released(agent, card, now))
    this.said.delete(card)
  }
}

/** A hold that ended: the agent holds nothing on this card. */
export function released(agent: string, card: string, at: number): UseSignal {
  return { agent, card, use: 'browser', verb: HOLD_VERB, point: null, viewport: null, box: null, label: null, line: null, own: false, at }
}
