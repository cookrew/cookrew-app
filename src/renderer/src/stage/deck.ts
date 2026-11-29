// THE AGENT'S FULL VIEW AS ONE CARD, PAGED SIDEWAYS (owner, 2026-11-29: "the
// agent moves to where the agents row was; the row goes, and left and right
// page the whole full view card, with the workspace card's motion").
//
// The deck is every agent of the workspace in the order the crew stands (the
// canvas's own order, never the rail's, which reshuffles as agents work), and
// each agent's subagents this turn dealt right after it, so the transcript of
// what an agent is waiting on is one page away from it. Pure, so the order
// and the settling are tested without a DOM.

import type { SubagentInfo } from '../../../shared/subagents'

export type DeckCard =
  | { readonly kind: 'agent'; readonly key: string; readonly id: string }
  | {
      readonly kind: 'sub'
      readonly key: string
      readonly parent: string
      readonly agentId: string
      /** Which of its parent's subagents this is, 1-based, and how many there are. */
      readonly nth: number
      readonly of: number
      readonly info: SubagentInfo
    }

export type DeckRef = { readonly kind: 'agent'; readonly id: string } | { readonly kind: 'sub'; readonly parent: string; readonly agentId: string }

export function deckOf(agentIds: readonly string[], subsOf: (id: string) => readonly SubagentInfo[]): DeckCard[] {
  return agentIds.flatMap((id): DeckCard[] => {
    const subs = subsOf(id)
    return [
      { kind: 'agent', key: id, id },
      ...subs.map((info, i): DeckCard => ({ kind: 'sub', key: `${id}/sub/${info.id}`, parent: id, agentId: info.id, nth: i + 1, of: subs.length, info }))
    ]
  })
}

export function deckIndexOf(deck: readonly DeckCard[], ref: DeckRef): number {
  return deck.findIndex((c) => (ref.kind === 'agent' ? c.kind === 'agent' && c.id === ref.id : c.kind === 'sub' && c.parent === ref.parent && c.agentId === ref.agentId))
}

/** The gap between two cards while one slides in beside the other, px. */
export const DECK_GAP = 16
/** How long a released card takes to settle, ms (deck.css · .cr-deck-sheet). */
export const DECK_SETTLE_MS = 360
/** Faster than this sideways, px per ms, a release turns a page however short the drag (the tile's flick). */
export const FLICK_PX_MS = 0.45

/**
 * Which way a released drag settles: -1 back a card, +1 on a card, 0 stay.
 * `drag` is how far the cards moved, in card widths (negative = towards the
 * next); `flick` is the release's direction when it was fast enough (-1, 0 or
 * 1, the same sign as drag), and adds half a card that way. Never past either end.
 */
export function settleStep(drag: number, flick: -1 | 0 | 1, at: number, count: number): -1 | 0 | 1 {
  const reach = -drag - flick * 0.5
  const want = Math.abs(reach) < 0.5 ? 0 : Math.sign(reach)
  if (want === 0 || at + want < 0 || at + want > count - 1) return 0
  return want as -1 | 1
}

/**
 * Where a card stands for its offset from the one shown, in card widths: one
 * card, no stack. Its neighbours wait just off either side, a gap apart, and
 * slide in with the finger; anything further than one card away is not drawn.
 */
export function sheetPose(offset: number): React.CSSProperties {
  const far = Math.abs(offset) > 1.05
  return {
    transform: `translateX(calc(${(offset * 100).toFixed(2).replace(/\.00$/, '')}% + ${(offset * DECK_GAP).toFixed(2).replace(/\.00$/, '')}px))`,
    ...(far ? { visibility: 'hidden' as const } : {})
  }
}

/**
 * WHICH AGENTS THE PAGER SHOWS (owner, 2026-11-29: "optimise the dots"). A
 * crew of twenty was twenty rings in a row that ran off a phone. The pager
 * shows `max` agents at most, the one in front kept near the middle, and the
 * two at each cut edge shrink, so the row says "there are more this way"
 * without counting them out. [from, to) over the agents, not the cards.
 */
export function pagerWindow(count: number, current: number, max: number): { from: number; to: number } {
  if (count <= max) return { from: 0, to: count }
  const from = Math.max(0, Math.min(count - max, current - Math.floor(max / 2)))
  return { from, to: from + max }
}

/** How far a shown agent is from a cut edge of the window: 2 at the edge, 1 next to it, 0 elsewhere. */
export function pagerEdge(i: number, win: { from: number; to: number }, count: number): 0 | 1 | 2 {
  const left = win.from > 0 ? i - win.from : Infinity
  const right = win.to < count ? win.to - 1 - i : Infinity
  const d = Math.min(left, right)
  return d === 0 ? 2 : d === 1 ? 1 : 0
}

/**
 * The agent that comes forward when the one in front leaves the crew (it was
 * deleted from its own card): the next one in the order it stood, else the
 * one before it. Null when it did not leave, or the crew changed wholesale
 * (another workspace), where following what needs you is the right answer.
 */
export function neighbourAfterRemoval(before: readonly string[], after: readonly string[], gone: string): string | null {
  if (after.includes(gone) || after.length === 0 || after.length >= before.length) return null
  const at = before.indexOf(gone)
  if (at < 0) return null
  const still = new Set(after)
  return before.slice(at + 1).find((id) => still.has(id)) ?? [...before.slice(0, at)].reverse().find((id) => still.has(id)) ?? null
}

/**
 * How far the cards stand off their rest: a drag counts only while the card it
 * was measured from is still in front. Once a page turn has handed the front
 * to the next card it reads as zero, in the same render, so the arriving card
 * is never posed where the old one had slid to (the 2026-11-29 bounce).
 */
export const dragFrom = (offset: { readonly key: string; readonly value: number }, frontKey: string): number =>
  offset.key === frontKey ? offset.value : 0
