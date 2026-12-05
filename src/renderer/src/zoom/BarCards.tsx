import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AgentCard, cardScaleStyle, markOverhang, useCardScale, type CardScale } from './AgentCard'
import { eatNextClick } from './ShelfCard'
import { ItemCard, type CrewFace, type ItemFace } from '../pets/ItemPets'
import { draftKey, getDraft } from '../prompt/prompt-draft'
import type { AgentView, ItemView } from './zoom-model'
import type { FaceBox } from './bar-pick'
import { BarWaitCard } from './BarWaitCard'
import { HitlMarkButtons, type MarkActions } from './BarMarks'
import { useWaitAnswer } from '../prompt/wait-answer'
import { promptBox } from '../prompt/box-focus'
import { isRemoteMode } from '../api'
import { openArtifact } from '../artifact/open-artifact'
import { filesSheet } from '../artifact/open-files'
import '../pets/pets.css'
import './agent-card.css'

/**
 * A BAR GROUP'S CARD, ABOVE THE BAR (owner, 2026-11-04; cut e-groups ·
 * 9-taps): the troop's own cards, not a third kind. An agent's is the crew
 * card (AgentCard, as ShelfCard floats it over the artifacts); an artifact's
 * is the troop's item card (ItemCard: the picture, who made it). It stands
 * over the face it opened from, above the bar — and above the prompt box,
 * which an agent's card opens in the bar's place. A press outside, Esc or ×
 * closes it; a card holding a draft stays. An agent's card wears Mark read and
 * Later left of its × (BarMarks.tsx).
 */

const GAP = 10
const EDGE = 8

/**
 * Where the card stands: centred over the tapped face, kept on screen, its
 * foot `GAP` above whichever is higher, the face or the bar and the box (`floor`);
 * never above the stage's top (`ceiling`), where it is pinned instead.
 */
export function barCardSpot(face: FaceBox, card: { readonly width: number; readonly height: number }, viewportWidth: number, floor: number, ceiling: number): { left: number; top: number } {
  const centre = face.left + face.width / 2
  const left = Math.min(Math.max(EDGE, centre - card.width / 2), Math.max(EDGE, viewportWidth - card.width - EDGE))
  const top = Math.max(ceiling + EDGE, Math.min(face.top, floor) - GAP - card.height)
  return { left: Math.round(left), top: Math.round(top) }
}

const boxOf = (r: DOMRect): FaceBox => ({ left: r.left, top: r.top, width: r.width, height: r.height })

/** The highest of the bar and the open prompt box over it: the card stands clear of both. */
const boxTop = (): number => {
  const tops = ['.cr-dock .cr-prompt', '.cr-prompt-tray', '.zv-controls'].map((sel) => document.querySelector(sel)?.getBoundingClientRect()).filter((r): r is DOMRect => !!r && r.height > 0).map((r) => r.top)
  return Math.min(window.innerHeight, ...tops)
}

const stageTop = (): number => Math.max(0, document.querySelector('.cr-stage')?.getBoundingClientRect().top ?? 0)

/** Presses that keep the card: on it, on a group's face (its own tap decides), in the prompt box. */
const KEEPS = '.zv-gf, .zv-group-more, .cr-prompt, .cr-dock, .pf-who, .cr-prompt-menu'

const ONE: CardScale = { scale: 1, narrow: false }

function BarCardFrame({ anchor, className, label, keep, onOutside, onClose, size = ONE, children }: {
  /** The face it opened from; its last place stands in once it has left the stack. */
  anchor: HTMLElement | null
  className: string
  label: string
  /** The card holds a draft: a press outside does not close it. */
  keep: () => boolean
  onOutside: (target: EventTarget | null) => boolean
  onClose: () => void
  /** An agent's card is drawn at the card stop's size (AgentCard.tsx · cardScaleStyle); a menu or an artifact 1:1. */
  size?: CardScale
  children: React.ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef<FaceBox | null>(null)
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const place = (): void => {
      const el = box.current
      if (!el) return
      if (anchor?.isConnected) {
        const r = anchor.getBoundingClientRect()
        if (r.width > 0) last.current = boxOf(r)
      }
      const face = last.current
      if (!face) return
      // The card's remove mark hangs past its corner (agent-card.css · .zv-del): it too stays on screen.
      const over = markOverhang(el)
      // A long menu scrolls inside its card (wait-choices.css): it never runs under the bar or off the top.
      if (el.classList.contains('wc-card')) el.style.maxHeight = `${Math.max(180, boxTop() - stageTop() - 20)}px`
      const next = barCardSpot(face, { width: el.offsetWidth * size.scale + over.right, height: el.offsetHeight * size.scale }, window.innerWidth, boxTop(), stageTop() + over.top)
      setSpot((at) => (at && at.left === next.left && at.top === next.top ? at : next))
    }
    // The box opens behind an agent's card (its flight is 360 ms): follow it a moment, and on any resize.
    let raf = 0
    let until = performance.now() + 700
    const follow = (): void => {
      place()
      raf = performance.now() < until ? requestAnimationFrame(follow) : 0
    }
    const again = (): void => {
      until = performance.now() + 400
      if (!raf) raf = requestAnimationFrame(follow)
    }
    follow()
    window.addEventListener('resize', again)
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(again) : null
    if (ro && box.current) ro.observe(box.current)
    const prompt = document.querySelector('.cr-dock')
    if (ro && prompt) ro.observe(prompt)
    return () => {
      cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', again)
    }
  }, [anchor, size.scale])

  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (e.button !== 0) return
      const t = e.target as Element | null
      if (!t || box.current?.contains(t) || t.closest?.(KEEPS) || keep()) return
      if (onOutside(t)) eatNextClick()
      onClose()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [keep, onOutside, onClose])

  return createPortal(
    <div ref={box} className={`cr-pet-card ag-ink zv-bar-card ${className}`} role="dialog" aria-label={label} style={{ ...cardScaleStyle(size), ...(spot ? { left: spot.left, top: spot.top } : { left: 0, top: 0, visibility: 'hidden' }) }}>
      {children}
    </div>,
    document.body
  )
}

/** The card's words live in the agent's draft store already (quick-reply.tsx): nothing more to keep. */
const KEEP_DRAFT = (): void => undefined

export function BarAgentCard({ agent, items, anchor, onOpen, onItem, onDelete, onOutside, onClose, marks }: {
  agent: AgentView
  items: readonly ItemView[]
  anchor: HTMLElement | null
  onOpen: () => void
  onItem: (id: string) => void
  onDelete?: () => void
  onOutside: (target: EventTarget | null) => boolean
  onClose: () => void
  /** Mark read and Later (BarMarks.tsx): null while the agent is not here for a reason with a known start. */
  marks?: MarkActions | null
}): React.JSX.Element {
  const keep = useRef(() => getDraft(draftKey(agent.id)).trim() !== '').current
  const size = useCardScale()
  // Waiting on a menu: the card carries its rows (BarWaitCard.tsx), the box's own stand down.
  const wait = useWaitAnswer(agent.id, promptBox.focus)
  if (wait.view) {
    return (
      <BarCardFrame anchor={anchor} className="wc-card needs" label={`${agent.name} needs you`} keep={keep} onOutside={onOutside} onClose={onClose}>
        <BarWaitCard agent={agent} view={wait.view} wait={wait} onOpen={onOpen} onReply={promptBox.focus} onClose={onClose} marks={marks} />
      </BarCardFrame>
    )
  }
  return (
    <BarCardFrame anchor={anchor} className={`ag-card zv-shelf-card${agent.phase === 'waiting' ? ' needs' : ''}`} label={`${agent.name}'s card`} keep={keep} onOutside={onOutside} onClose={onClose} size={size}>
      <AgentCard agent={agent} items={items} onOpen={onOpen} onItem={onItem} onDelete={onDelete} onDraft={KEEP_DRAFT} marks={marks} />
    </BarCardFrame>
  )
}

const NEVER = (): boolean => false

export function BarItemCard({ item, crew, since, anchor, onOpen, onAgent, onOutside, onClose }: {
  item: ItemFace
  crew: ReadonlyMap<string, CrewFace>
  since?: string
  anchor: HTMLElement | null
  onOpen: () => void
  onAgent: (id: string) => void
  onOutside: (target: EventTarget | null) => boolean
  onClose: () => void
}): React.JSX.Element {
  return (
    <BarCardFrame anchor={anchor} className={`item-card item ${item.kind}`} label={item.title} keep={NEVER} onOutside={onOutside} onClose={onClose}>
      <ItemCard item={item} crew={crew} since={since} controls={{ draft: KEEP_DRAFT, open: onOpen, close: onClose }} onAgent={onAgent} />
      {isRemoteMode() && (
        <div className="zv-artifact-actions">
          <button
            type="button"
            className="cr-pet-card-open zv-open-here"
            title="Show it on this device"
            onClick={() => {
              filesSheet.close()
              openArtifact(item.id, item.title)
              onClose()
            }}
          >
            OPEN HERE
          </button>
          <button
            type="button"
            className="cr-pet-card-open zv-open-here"
            onClick={() => {
              filesSheet.open()
              onClose()
            }}
          >
            Files
          </button>
        </div>
      )}
    </BarCardFrame>
  )
}

interface AwayCardProps {
  face: React.ReactNode
  title: string
  where: string
  /** Another machine's (phase 6, BarRemote.tsx): "in <workspace> · on <machine>", and Open goes to that machine. */
  machine?: string
  /** What it waits for, its reply's first line, or what changed. */
  line: string | null
  since?: string
  onOpen: () => void
  /** An agent's: Mark read and Later at the head's end (BarMarks.tsx). Never an artifact's. */
  marks?: MarkActions | null
}

/** The read-only card's words and its way there, without its frame. */
export function AwayCardBody({ face, title, where, machine, line, since, onOpen, marks }: AwayCardProps): React.JSX.Element {
  return (
    <>
      <div className="zv-away-head">
        <span className="zv-away-face" aria-hidden="true">{face}</span>
        <div className="zv-away-names">
          <b>{title}</b>
          <p className="zv-bar-where">in {where}{machine ? ` · on ${machine}` : ''}</p>
        </div>
        <HitlMarkButtons name={title} actions={marks} look="away" />
      </div>
      {line && <p className="zv-away-line">{line}</p>}
      {since && <p className="cr-pet-since">{since}</p>}
      <button type="button" className="zv-away-open" onClick={onOpen}>{machine ? `Open on ${machine}` : `Open in ${where}`}</button>
    </>
  )
}

/**
 * A CARD OF ANOTHER WORKSPACE, READ-ONLY (plan docs/hitl-cross-workspace-2026-11-15
 * · v6.2): who or what it is, where, and why it is here. No reply box: the box
 * speaks only to the open workspace. Open (or the face tapped again) jumps there.
 */
export function BarAwayCard({ anchor, onOutside, onClose, ...body }: AwayCardProps & {
  anchor: HTMLElement | null
  onOutside: (target: EventTarget | null) => boolean
  onClose: () => void
}): React.JSX.Element {
  const on = body.machine ? `, on ${body.machine}` : ''
  return (
    <BarCardFrame anchor={anchor} className={`zv-away-card${body.machine ? ' remote' : ''}`} label={`${body.title}, in ${body.where}${on}`} keep={NEVER} onOutside={onOutside} onClose={onClose}>
      <AwayCardBody {...body} />
    </BarCardFrame>
  )
}
