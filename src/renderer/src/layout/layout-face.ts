/**
 * WHICH FACE A BROWSER CARD SHOWS, AND WHAT ITS BADGE AND HINT SAY.
 *
 * The picture (MobileBrowserFrame: the card's Chrome as video) is the face of every card when the layout stream
 * is off (path/layout-flag.ts), refused, or has fallen back. A web page on the phone/console gets the layout
 * stream (LayoutFrame.tsx) by default, and a badge says which of the two is drawn: the Chinese word for native,
 * or for picture, with why the picture when it fell back.
 */
import type { StreamClient } from '../browser-stream'
import type { LayoutPhase, LayoutReason } from './layout-phase'

export type LiveFace = 'picture' | 'layout'

/** The layout stream for a remote web card with the switch on; the picture otherwise. */
export function layoutFaceFor(options: { readonly client: StreamClient; readonly vphone: boolean; readonly enabled: boolean }): LiveFace {
  return options.enabled && options.client === 'remote' && !options.vphone ? 'layout' : 'picture'
}

/** What a card's layout stream is doing: off (the flag, or the card is closed), or a phase of the copy. */
export type LayoutView = { readonly kind: 'off' } | LayoutPhase

export interface LayoutBadge {
  readonly text: '原生' | '画面'
  /** Why the picture, shown beside it; null for the native copy. */
  readonly why: string | null
}

const WHY: Record<LayoutReason | 'loading', string> = {
  loading: 'loading',
  page: 'this page needs the picture',
  overflow: 'page too large',
  unsteady: 'sync unstable',
  broken: 'native failed',
  closed: 'native line closed',
  refused: 'native line not connected',
  timeout: 'native load timed out',
  unsealed: 'line not encrypted'
}

export function layoutBadge(view: LayoutView): LayoutBadge | null {
  if (view.kind === 'off') return null
  if (view.kind === 'native') return { text: '原生', why: null }
  return { text: '画面', why: WHY[view.kind === 'loading' ? 'loading' : view.reason] }
}

/** What this card has cost, as the badge says it: B, KB or MB, nothing before the first byte. */
export function layoutTrafficText(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export interface LayoutBadgeFacts {
  /** Text received on the layout socket since the card opened. */
  readonly bytes: number
}

/** The badge's whole line: the face, why the picture, what it cost. */
export function layoutBadgeText(view: LayoutView, facts: LayoutBadgeFacts): string | null {
  const badge = layoutBadge(view)
  if (badge === null) return null
  const parts = badge.why === null ? [badge.text] : [badge.text, badge.why]
  const traffic = layoutTrafficText(facts.bytes)
  if (traffic !== null) parts.push(traffic)
  return parts.join(' · ')
}

/** What the hint over the copy says: the Mac refused the finger because an agent holds the card. */
export const LAYOUT_HINT_TEXT = {
  readonly: 'read-only · the Mac did not carry this out'
} as const

export type LayoutHint = keyof typeof LAYOUT_HINT_TEXT
