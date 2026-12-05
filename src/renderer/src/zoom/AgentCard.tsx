import { createContext, useContext } from 'react'
import { AgentFace, useAgentWord } from './AgentFace'
import { useNameEdit } from './NameEdit'
import { CardBody } from './CardBody'
import { QuickReply, useQuickReply, type QuickReplyState } from './quick-reply'
import { NOTE_GLYPH, Page } from './ZoomParts'
import { HitlMarkButtons, type MarkActions } from './BarMarks'
import type { AgentView, ItemView } from './zoom-model'
import './agent-card.css'

/**
 * AN AGENT'S CARD, FLOATING (owner, 2026-11-01): in a full view the crew view
 * is not on screen, so the agent group shows the card itself, beside the face
 * that was clicked. It is the crew view's card, not a look-alike: the same
 * AgentView (zoom-model.ts · agentViewOf, from the one crew list), the same
 * parts with the same classes (ZoomParts · AgentNode and LinkNode), each
 * where the zoom painter puts it when the card is open (zoom-frame.ts):
 * the face in the corner, name, state and counts beside it, the latest turn,
 * three thumbnails with their item's coin, the reply box, and the × that
 * removes the agent (the app's confirm dialog asks). Its face opens the full
 * view, as the crew card's does; a tap outside or Escape closes it.
 *
 * Its first version laid the same parts out in a column of its own, with an
 * OPEN and a close button: two cards that did not look alike (owner,
 * 2026-11-01: "the two cards are still not the same").
 *
 * Classes the troop's motion finds (pets/pet-zoom.ts · CARD_PARTS) stay on
 * the parts they name, so the face still zooms into it.
 */

/**
 * A FLOATING CARD IS THE CARD STOP'S SIZE (owner, 2026-11-17: the popout was
 * not the agent card's size; the agents view pops a same-size card in place
 * of zooming). The crew's card is drawn by the camera at the card stop's scale
 * (zoom-camera.ts · cardStopCamera: 1.4 on a desk, up to 1.5 on a phone, less
 * where the screen is small); a card floated over the page (ShelfCard, the
 * bar's BarAgentCard) is drawn at that scale too, from its top-left corner. On
 * a phone its words are pinned the way the card stop's are (phone-type.css ·
 * --zv-k-card), so they read the same size; on a desk they grow with the card,
 * as there. ZoomView provides it; outside one a card is 1:1.
 */
export interface CardScale {
  readonly scale: number
  readonly narrow: boolean
}
export const CardScaleContext = createContext<CardScale>({ scale: 1, narrow: false })
export const useCardScale = (): CardScale => useContext(CardScaleContext)

/**
 * The floating card's own style at this scale: its corner stays where it is
 * placed. The scale rides --zv-card-s, which the card's CSS reads for its rest
 * and for its arrival (zoom.css · .zv-shelf-card, bar-groups.css · .zv-bar-card),
 * so it settles from 0.96 of its size, not from 1:1.
 */
export function cardScaleStyle({ scale, narrow }: CardScale): React.CSSProperties {
  if (scale === 1) return {}
  const s = scale.toFixed(4)
  return { '--zv-card-s': s, transformOrigin: '0 0', ...(narrow ? { '--zv-k-card': s } : {}) } as React.CSSProperties
}

/** How far the card's remove mark hangs past its right edge and above its top, as seen (the transform counted). */
export function markOverhang(card: HTMLElement): { right: number; top: number } {
  const mark = card.querySelector<HTMLElement>('.zv-del')
  if (!mark) return { right: 0, top: 0 }
  const m = mark.getBoundingClientRect()
  const c = card.getBoundingClientRect()
  return { right: Math.max(0, Math.ceil(m.right - c.right)), top: Math.max(0, Math.ceil(c.top - m.top)) }
}

/** Thumbnails on the card, as the crew card's strip holds. */
export const CARD_THUMBS = 3

/**
 * The open card's geometry, in the painter's own numbers: the origin is the
 * face's centre, the card box starts 34px up and left of it (zoom.css · .zv-card,
 * 260x244).
 */
export const CARD_POSE = {
  origin: 34,
  /** The face is drawn at this scale on the open card (the painter's lerp(1, 0.62, …)). */
  face: 0.62,
  name: { x: 30, y: -24 },
  meta: { x: 30, y: -2 },
  body: { x: -18, y: 32 },
  thumb: (k: number) => ({ x: 17 + 79 * k, y: 136 }),
  coin: { x: -27, y: -18, s: 0.45 }
} as const

const at = (p: { x: number; y: number }): React.CSSProperties => ({ transform: `translate(${p.x}px, ${p.y}px)` })

/** The card's name: its words, and what a press on them does (renaming, on this machine's own agents). */
export interface CardTitle {
  readonly view: React.ReactNode
  readonly hostProps: React.HTMLAttributes<HTMLDivElement>
}

/**
 * THE CARD'S PLATE, WHOEVER'S AGENT IT IS (owner, 2026-11-28: every device's
 * agents worked as this machine's). The parts at the painter's poses, drawn
 * from an AgentView and a reply box's state; no hook of its own, so this
 * machine's card (AgentCard) and another machine's (RemotePickCard) are the
 * same card. `attach`: the box takes a pasted or dropped screenshot (only
 * where the file can reach the agent: this machine).
 */
export function AgentCardPlate({
  agent,
  items,
  title,
  reply,
  attach = true,
  onOpen,
  onItem,
  onDelete,
  marks
}: {
  agent: AgentView
  items: readonly ItemView[]
  title: CardTitle
  reply: QuickReplyState
  attach?: boolean
  onOpen: () => void
  onItem: (id: string) => void
  onDelete?: () => void
  /** The bar's card: Mark read and Later, left of the × (BarMarks.tsx); absent on every other card. */
  marks?: MarkActions | null
}): React.JSX.Element {
  const { origin, face, name, meta, body, thumb, coin } = CARD_POSE
  const shown = useAgentWord(agent.id, agent.status, agent.word)
  return (
    <div className="ag-plate" style={{ left: origin, top: origin }}>
      <button type="button" className="zv-av cr-pet-card-face" style={{ transform: `scale(${face})` }} title={`Open ${agent.name} in full`} aria-label={`Open ${agent.name} in full`} onClick={onOpen}>
        <AgentFace id={agent.id} preset={agent.preset} orch={agent.orch} status={agent.status} weight="large" />
      </button>
      <div className="zv-nm cr-pet-card-name" style={at(name)} {...title.hostProps}>
        {title.view}
      </div>
      <div className="ag-meta cr-pet-card-meta" style={at(meta)}>
        <span className={`zv-st ${shown.tone}`}>{shown.word}</span>
        {/* No count of browsers and notes: the artifacts' own count below says it (owner, 2026-11-30). */}
        <span className="zv-cnt" />
      </div>
      <HitlMarkButtons name={agent.name} actions={marks} look="plate" />
      {onDelete && (
        <button type="button" className="zv-del" title={`Remove ${agent.name}`} aria-label={`Remove ${agent.name}`} onClick={onDelete}>
          ×
        </button>
      )}
      <CardBody agent={agent} sent={reply.sent} roomy={items.length === 0} className="zv-body cr-pet-card-turn" style={at(body)} />
      {items.length > 0 &&
        items.slice(0, CARD_THUMBS).map((item, k) => (
          <button key={item.id} type="button" className={`zv-lk ag-lk ${item.kind}`} style={at(thumb(k))} title={item.title} aria-label={`Open ${item.kind}: ${item.title}`} onClick={() => onItem(item.id)}>
            <span className={`zv-th ${item.kind}`}>
              <Page item={item} />
            </span>
            <span className="zv-coin" style={{ transform: `translate(${coin.x}px, ${coin.y}px) scale(${coin.s})` }}>
              <span className="zv-face zv-face-item" style={item.kind === 'browser' ? { background: item.tint } : undefined}>
                {item.kind === 'browser' ? item.initial : NOTE_GLYPH}
              </span>
            </span>
          </button>
        ))}
      <QuickReply agent={agent} reply={reply} attach={attach} className="zv-reply cr-pet-card-ask" />
    </div>
  )
}

export function AgentCard({
  agent,
  items,
  onOpen,
  onItem,
  onDelete,
  onDraft,
  marks
}: {
  agent: AgentView
  /** Its browsers and notes, newest wire first. */
  items: readonly ItemView[]
  /** In full: this agent's full view. */
  onOpen: () => void
  onItem: (id: string) => void
  /** Remove the agent (the app's confirm dialog asks); absent where removing is not offered. */
  onDelete?: () => void
  /** The draft, so a tap outside does not throw it away (PetTroop). */
  onDraft: (text: string) => void
  /** The bar's card only: Mark read and Later (BarMarks.tsx). */
  marks?: MarkActions | null
}): React.JSX.Element {
  const reply = useQuickReply(agent.id, onDraft, true, agent.name)
  // Its name renames on a double-click, as the crew card's does (NameEdit.tsx).
  const title = useNameEdit(agent.id, agent.name)
  return <AgentCardPlate agent={agent} items={items} title={title} reply={reply} onOpen={onOpen} onItem={onItem} onDelete={onDelete} marks={marks} />
}
