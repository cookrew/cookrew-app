/**
 * WHICH FACE A BROWSER CARD SHOWS, AND WHAT ITS BADGE SAYS.
 *
 * The picture (MobileBrowserFrame: the card's Chrome as video) is the face of
 * every card, and with the flag off (path/replica-flag.ts) the only one: the
 * browser layer then renders it itself, as 0.6.97 did. With the flag on, a web
 * page on the phone/console gets the native replica over the picture
 * (ReplicaFrame.tsx), and a badge says which of the two is drawn: the Chinese
 * word for native, or for picture, with why the picture when it fell back to it.
 */
import type { StreamClient } from '../browser-stream'
import type { ReplicaPhase, ReplicaReason } from './replica-apply'

export type LiveFace = 'picture' | 'replica' | 'layout'

/**
 * Which face a card shows. `enabled` is the old DOM replica's opt-in flag;
 * `layout` the layout stream's (on by default, path/replica-flag.ts). An
 * explicit replica opt-in wins: it is a deliberate choice of the old path.
 */
export function replicaFaceFor(options: {
  readonly client: StreamClient
  readonly vphone: boolean
  readonly enabled: boolean
  readonly layout?: boolean
}): LiveFace {
  // The desktop draws its own Chrome over a port at full rate; a use card (a screen, a phone, a camera) has no page to copy.
  if (options.client !== 'remote' || options.vphone) return 'picture'
  if (options.enabled) return 'replica'
  return options.layout === true ? 'layout' : 'picture'
}

/** What a card's replica is doing: off (the flag, or the card is closed), or a phase of the copy. */
export type ReplicaView = { readonly kind: 'off' } | ReplicaPhase

export interface ReplicaBadge {
  readonly text: '原生' | '画面'
  /** Why the picture, shown beside it; null for the native copy. */
  readonly why: string | null
}

const WHY: Record<ReplicaReason | 'loading', string> = {
  loading: '载入中',
  page: '此页不支持原生',
  overflow: '页面太大',
  unsteady: '同步不稳',
  broken: '原生出错',
  closed: '原生线路断开',
  refused: '原生线路未接通',
  timeout: '原生载入超时',
  unsealed: '线路未加密'
}

export function replicaBadge(view: ReplicaView): ReplicaBadge | null {
  if (view.kind === 'off') return null
  if (view.kind === 'native') return { text: '原生', why: null }
  return { text: '画面', why: WHY[view.kind === 'loading' ? 'loading' : view.reason] }
}

/**
 * WHAT THIS CARD HAS COST, AS THE BADGE SAYS IT (owner 2026-12-02: the phone
 * spent 2.22 GB of a 2 GB plan in two days, and the owner could not see where
 * it went). B, KB or MB, one decimal past the first thousand; nothing at all
 * before the first byte.
 */
export function replicaTrafficText(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

export interface ReplicaBadgeFacts {
  /** Text received on the replica socket since the card opened (replica-traffic.ts). */
  readonly bytes: number
  /** Did this phone ask for the low-data plan (path/replica-flag.ts)? */
  readonly lowData: boolean
}

/** The badge's whole line: the face, why the picture, what it cost, and whether low data was asked for. */
export function replicaBadgeText(view: ReplicaView, facts: ReplicaBadgeFacts): string | null {
  const badge = replicaBadge(view)
  if (badge === null) return null
  const parts = badge.why === null ? [badge.text] : [badge.text, badge.why]
  const traffic = replicaTrafficText(facts.bytes)
  if (traffic !== null) parts.push(traffic)
  if (facts.lowData) parts.push('低流量')
  return parts.join(' · ')
}

export interface ReplicaFit {
  /** The copy is laid out at the page's own viewport, and scaled by this to fit the card. */
  readonly scale: number
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** The page viewport `vw` x `vh`, scaled to fit `box` and centred in it (letterboxed, as the picture is). */
export function replicaFit(box: { readonly w: number; readonly h: number }, vw: number, vh: number): ReplicaFit {
  if (vw <= 0 || vh <= 0) return { scale: 1, left: 0, top: 0, width: Math.max(box.w, 0), height: Math.max(box.h, 0) }
  if (box.w <= 0 || box.h <= 0) return { scale: 1, left: 0, top: 0, width: vw, height: vh }
  const scale = Math.min(box.w / vw, box.h / vh)
  return { scale, left: (box.w - vw * scale) / 2, top: (box.h - vh * scale) / 2, width: vw, height: vh }
}
