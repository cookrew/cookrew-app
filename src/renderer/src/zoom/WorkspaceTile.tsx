import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AgentFace } from './AgentFace'
import { GroupFace, GroupSeal, GROUP_STEP, groupFade } from './agents-group'
import { Counts } from './page-parts'
import { byStatus } from './ink-status'
import type { AgentView, ItemView, MarkView } from './zoom-model'
import { sameProps } from './same-props'
import { focusPickBox } from './use-agent-keys'
import './workspace-tile.css'
import './devices-agents.css'

const WorkspaceTileCard = lazy(() => import('./WorkspaceTileCard').then((module) => ({ default: module.WorkspaceTileCard })))
const WorkspaceTileShot = lazy(() => import('./WorkspaceTileShot').then((module) => ({ default: module.WorkspaceTileShot })))

type Bind = (key: string) => (el: HTMLElement | null) => void
/**
 * The agent the keys stand on, when it is in this tile (agent-keys.ts): its card comes up as a click on
 * its face brings it, and `keys` puts the caret in its reply box, so the next words go to it.
 */
export type TilePick = { readonly agent: string; readonly keys: boolean } | null
/** `onPick`: a face pressed here (its agent), or null when the card the keys stood on went back by itself. */
type TileProps = { mark: MarkView; open?: boolean; bind: Bind; onOpen: (agentId?: string, full?: boolean) => void; onOpenItems?: (itemId?: string, full?: boolean) => void; pick?: TilePick; onPick?: (agentId: string | null) => void }
type Mode = 'bag' | 'agent'
/** How long an opened fan stays once the pointer leaves or the finger lifts (owner, 2026-11-17: 1 s). */
const LINGER_MS = 1000
const DECK_DEPTHS = [1, 2, 6, 30] as const
export const deckDepth = (total: number): number => DECK_DEPTHS.filter((n) => total >= n).length
const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value))
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`

function useSwipe(count: number, step: number, onDrag?: () => void) {
  const [index, setIndex] = useState(0)
  const [dx, setDx] = useState(0)
  const [dragging, setDragging] = useState(false)
  const gesture = useRef<{ x: number; y: number; t: number; id: number; active: boolean } | null>(null)
  const moved = useRef(false)
  const wheel = useRef({ amount: 0, timer: 0 })
  const go = useCallback((value: number) => setIndex(clamp(Math.round(value), 0, Math.max(0, count - 1))), [count])
  const handlers = {
    onPointerDown: (event: React.PointerEvent) => {
      if (event.button !== 0) return
      gesture.current = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId, active: false }
      moved.current = false
    },
    onPointerMove: (event: React.PointerEvent) => {
      const start = gesture.current
      if (!start || start.id !== event.pointerId) return
      const dxNow = event.clientX - start.x
      const dyNow = event.clientY - start.y
      if (!start.active) {
        if (Math.abs(dxNow) < 6) return
        if (Math.abs(dyNow) > Math.abs(dxNow)) return void (gesture.current = null)
        start.active = true
        moved.current = true
        setDragging(true)
        onDrag?.()
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      const position = index - dxNow / step
      setDx(position < 0 || position > count - 1 ? dxNow * 0.35 : dxNow)
    },
    onPointerUp: (event: React.PointerEvent) => {
      const start = gesture.current
      gesture.current = null
      if (!start?.active) return
      const dxNow = event.clientX - start.x
      const velocity = dxNow / Math.max(1, performance.now() - start.t)
      const flick = Math.abs(velocity) > 0.45 ? -Math.sign(velocity) : 0
      go(index - dxNow / step + flick * 0.5)
      setDx(0)
      setDragging(false)
    },
    onPointerCancel: () => {
      gesture.current = null
      setDx(0)
      setDragging(false)
    },
    onWheel: (event: React.WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
      wheel.current.amount += event.deltaX
      if (Math.abs(wheel.current.amount) > 40) {
        onDrag?.()
        go(index + Math.sign(wheel.current.amount))
        wheel.current.amount = 0
      }
      window.clearTimeout(wheel.current.timer)
      wheel.current.timer = window.setTimeout(() => (wheel.current.amount = 0), 160)
    },
    onClickCapture: (event: React.MouseEvent) => {
      if (!moved.current) return
      moved.current = false
      event.stopPropagation()
      event.preventDefault()
    }
  }
  return { index, pos: index - dx / step, dragging, go, handlers }
}

function lookOf(item: ItemView): 'doc' | 'dash' | 'code' {
  const sum = [...item.id].reduce((total, char) => total + char.charCodeAt(0), 0)
  return sum % 3 === 0 ? 'dash' : sum % 3 === 1 ? 'code' : 'doc'
}

function Thumb({ item }: { item: ItemView }): React.JSX.Element {
  if (item.kind === 'note') return <div className="dm-page note"><b>{item.title}</b><i /><i /><i style={{ width: '62%' }} /></div>
  const look = lookOf(item)
  return (
    <div className={`dm-page browser ${look}`}>
      <div className="dm-bar"><i style={{ background: item.tint }} /><span>{item.host}</span></div>
      {look === 'dash' && <div className="dm-dash"><b style={{ background: item.tint }} /><em /><em /><em /><i /><i /></div>}
      {look === 'code' && <div className="dm-code"><b style={{ background: item.tint }} />{[90, 70, 84, 40, 76, 62].map((width, index) => <i key={index} style={{ width: `${width}%`, marginLeft: index % 3 ? 12 : 0 }} />)}</div>}
      {look === 'doc' && <div className="dm-doc"><b style={{ background: item.tint }} /><i /><i /><i style={{ width: '70%' }} /><i /><i style={{ width: '55%' }} /></div>}
    </div>
  )
}

function Shot({ item, owner }: { item: ItemView; owner: string }): React.JSX.Element {
  const drawn = <Thumb item={item} />
  return <Suspense fallback={drawn}><WorkspaceTileShot item={item} owner={owner}>{drawn}</WorkspaceTileShot></Suspense>
}

function sheetPose(offset: number, depth: number): React.CSSProperties {
  let percent = 0
  let x = 0
  let y = 0
  let rotation = 0
  let opacity = 1
  if (offset < 0) {
    const leaving = Math.min(1.2, -offset)
    percent = -leaving * 128
    y = leaving * 4
    rotation = -1.5 - leaving * 9
    opacity = leaving < 0.55 ? 1 : Math.max(0, 1 - (leaving - 0.55) / 0.45)
  } else {
    const back = Math.max(0, depth - 1)
    const behind = Math.min(offset, back)
    x = behind * 7
    y = behind * -5
    rotation = behind < 1 ? -1.5 + behind * 3.7 : behind * 2.2
    if (offset > back) {
      const entering = Math.min(1, offset - back)
      x += entering * 7
      y -= entering * 5
      rotation += entering * 2.2
      opacity = 1 - entering
    }
  }
  return { transform: `translate(calc(${percent.toFixed(2)}% + ${x.toFixed(2)}px), ${y.toFixed(2)}px) rotate(${rotation.toFixed(2)}deg)`, opacity, zIndex: Math.round(100 - offset * 10) }
}

function Fan({ items, total, position, owner }: { items: readonly ItemView[]; total: number; position: number; owner: string }): React.JSX.Element {
  if (total === 0 || items.length === 0) return <div className="dm-none">no artifacts</div>
  const depth = Math.max(1, deckDepth(total))
  const base = Math.floor(position)
  const first = Math.max(0, base - 1)
  return <div className="dm-bag">{items.slice(first, Math.min(items.length, base + depth + 1)).map((item, index) => {
    const offset = first + index - position
    const front = Math.abs(offset) < 0.5
    return <div key={item.id} className={`dm-bag-sheet${front ? ' front' : ''}`} style={sheetPose(offset, depth)}>{front ? <Shot item={item} owner={owner} /> : <Thumb item={item} />}</div>
  })}</div>
}

function EmbeddedCard({ agent, items, onOpen, onItem }: { agent: AgentView; items: readonly ItemView[]; onOpen: () => void; onItem: (id: string) => void }): React.JSX.Element {
  return <Suspense fallback={null}><WorkspaceTileCard agent={agent} items={items} onOpen={onOpen} onItem={onItem} /></Suspense>
}

const sameDeck = (a: readonly ItemView[], b: readonly ItemView[]): boolean => a.length === b.length && a.every((item, index) => {
  const other = b[index]
  return item.id === other.id && item.kind === other.kind && item.title === other.title && item.host === other.host && item.owners.length === other.owners.length && item.owners.every((owner, ownerIndex) => owner === other.owners[ownerIndex])
})

/**
 * A FACE'S SECOND TAP OPENS THE AGENT (owner, 2026-11-29). The first tap brings the
 * agent's card up in the tile; tapping the same face again — or its name, beside it
 * — goes to the agent's full view. One face, two steps, and the step is visible:
 * the card is already open when the second tap can mean "open".
 */
export const faceTapOpensAgent = (mode: string, selectedId: string | null, agentId: string): boolean =>
  mode === 'agent' && selectedId === agentId

export const sameTile = (a: TileProps, b: TileProps): boolean =>
  sameDeck(a.mark.deck, b.mark.deck) && JSON.stringify(a.mark.agents) === JSON.stringify(b.mark.agents) &&
  sameProps({ ...a, mark: { ...a.mark, deck: [], agents: undefined } }, { ...b, mark: { ...b.mark, deck: [], agents: undefined } })

export const WorkspaceTile = memo(function WorkspaceTile({ mark, open = false, bind, onOpen, onOpenItems, pick = null, onPick }: TileProps): React.JSX.Element {
  // In the order the owner reads a crew: who needs them first (ink-status.ts · byStatus).
  const agents = useMemo(() => byStatus(mark.agents ?? []), [mark.agents])
  const [mode, setMode] = useState<Mode>('bag')
  const [openFan, setOpenFan] = useState(false)
  const linger = useRef<number | null>(null)
  // An agent's card, opened by a click, goes back to the fan this long after the mouse leaves the agent
  // (its row of faces and its card), not the whole tile (owner, 2026-11-17: "鼠标移开后正文内容也只显示一秒").
  // A card holding the focus (its reply box) stays.
  const cardLinger = useRef<number | null>(null)
  const touching = useRef(false)
  const openedBy = useRef<'mouse' | 'touch'>('touch')
  const pointer = useRef<'mouse' | 'touch'>('mouse')
  const total = (mark.browsers ?? 0) + (mark.notes ?? 0)
  const items = mark.deck
  const artifacts = useSwipe(items.length, 220)
  // A swipe along the faces shows another agent than the keys stood on: they let go of it (release).
  const row = useSwipe(Math.max(agents.length, mark.presets.length), GROUP_STEP, () => { setMode('agent'); release() })
  const at = clamp(Math.round(row.pos), 0, Math.max(0, agents.length - 1))
  const selected = agents[at] ?? null
  const clearTimer = (timer: { current: number | null }): void => { if (timer.current !== null) window.clearTimeout(timer.current); timer.current = null }
  const closeSoon = (): void => { clearTimer(linger); linger.current = window.setTimeout(() => { linger.current = null; setOpenFan(false) }, LINGER_MS) }
  const showFan = (by: 'mouse' | 'touch'): void => { if (items.length === 0) return; clearTimer(linger); openedBy.current = by; setOpenFan(true) }
  const holdCard = (event: React.PointerEvent): void => { if (event.pointerType === 'mouse') clearTimer(cardLinger) }
  const leaveCard = (event: React.PointerEvent): void => {
    if (event.pointerType !== 'mouse' || mode !== 'agent') return
    const card = event.currentTarget.closest('.dm-tile')?.querySelector('.dm-ov-layer') ?? null
    clearTimer(cardLinger)
    cardLinger.current = window.setTimeout(() => {
      cardLinger.current = null
      if (card?.contains(document.activeElement)) return
      setMode('bag')
      // The card the keys stood on went back: they start again from it, and Esc steps out.
      release()
    }, LINGER_MS)
  }
  const showAgent = (agent: AgentView): void => { clearTimer(linger); clearTimer(cardLinger); setOpenFan(false); row.go(Math.max(0, agents.findIndex((entry) => entry.id === agent.id))); setMode('agent') }
  const selectAgent = (agent: AgentView): void => { showAgent(agent); onPick?.(agent.id) }
  const tile = useRef<HTMLElement>(null)
  /** Read by the card's linger timer: whether the keys stand here, and who to tell. */
  const held = useRef(false)
  const onPickNow = useRef(onPick)
  /** This tile let go of the keys' agent itself (its card went, or shows another): the page forgets it, the tile stays as it is. */
  const release = (): void => {
    if (!held.current) return
    wasPicked.current = false
    onPickNow.current?.(null)
  }
  const front = items[clamp(artifacts.index, 0, Math.max(0, items.length - 1))] ?? null
  const tied = front ? agents.filter((agent) => front.owners.includes(agent.id)) : []
  const cardItems = selected ? items.filter((item) => item.owners.includes(selected.id)) : []
  const showItem = (id: string): void => { const index = items.findIndex((item) => item.id === id); if (index >= 0) artifacts.go(index); setMode('bag'); release(); showFan(pointer.current) }
  const known = mark.browsers !== null && mark.notes !== null
  const itemsDoor = known && total > 0 && onOpenItems

  useEffect(() => { if (openFan && openedBy.current === 'touch' && !touching.current) closeSoon() }, [artifacts.index, openFan])
  useEffect(() => () => { clearTimer(linger); clearTimer(cardLinger) }, [])
  useEffect(() => { setMode('bag'); setOpenFan(false); row.go(0); clearTimer(linger) }, [mark.id])
  // THE KEYS STAND ON AN AGENT HERE (agent-keys.ts): its card comes up, and goes when they move on or let go.
  const picked = pick ? agents.find((agent) => agent.id === pick.agent) ?? null : null
  const wasPicked = useRef(false)
  held.current = picked !== null
  onPickNow.current = onPick
  useEffect(() => {
    if (!picked) {
      if (wasPicked.current) setMode('bag')
      wasPicked.current = false
      return
    }
    wasPicked.current = true
    showAgent(picked)
    // The caret in its reply box, once the card (a lazy chunk) is there.
    if (pick?.keys && tile.current) return focusPickBox(tile.current, '.dm-ov-layer.on .zv-reply input')
  }, [picked?.id, pick?.keys]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={bind(open ? 'openMark' : `mark:${mark.id}`)} className="zv-mark" data-ws={mark.id} data-open={open || undefined} data-waiting={mark.waitingCount > 0 || undefined}>
      <div className="zv-tile" />
      <section ref={tile} className={`dm-tile ${mode}${openFan ? ' peeking' : ''}`} data-mode={mode} data-front={artifacts.index} data-open={openFan || undefined} onPointerDownCapture={(event) => { pointer.current = event.pointerType === 'mouse' ? 'mouse' : 'touch' }}>
        {/* THE NAME IS THE WORKSPACE (owner, 2026-11-28). It used to open the selected agent's card in
            agent mode and the crew in bag mode: one spot, two meanings. Tapping the name always opens the crew. */}
        <header onClick={() => onOpen()}><h3>{mark.name}</h3>{mark.waitingCount > 0 && <i className="dm-wait">{mark.waitingCount}</i>}</header>
        <div className={`dm-row${row.dragging ? ' dragging' : ''}`} {...row.handlers} data-on={mode === 'agent' || undefined} onPointerEnter={holdCard} onPointerLeave={leaveCard} onClick={() => onOpen()}>
          <div className="dm-crew">
            {selected && <div className="dm-card-head" role="button" tabIndex={0} aria-label={`Open ${selected.name}`} onClick={(event) => { event.stopPropagation(); onOpen(selected.id) }} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(selected.id) } }}><div className="zv-nm">{selected.name}</div><div className="ag-meta"><span className={`zv-st ${selected.status}`}>{selected.word}</span><span className="zv-cnt"><Counts browsers={selected.browsers} notes={selected.notes} /></span></div></div>}
            {mark.presets.map((preset, index) => {
              const distance = index - row.pos
              if (distance < -1.5 || distance > 14) return null
              const agent = agents[index]
              return <button key={agent?.id ?? `${mark.id}:${index}`} type="button" className="dm-head" aria-current={mode === 'agent' && agent !== undefined && selected?.id === agent.id ? 'true' : undefined} style={{ transform: `translate(${(12 + distance * GROUP_STEP + (mode === 'agent' ? Math.max(0, Math.min(1, distance)) * 176 : 0)).toFixed(1)}px, -50%)`, opacity: groupFade(distance) }} aria-label={agent?.name ?? `Agent ${index + 1}`} onClick={(event) => { event.stopPropagation(); if (!agent) { onOpen(); return } if (faceTapOpensAgent(mode, selected?.id ?? null, agent.id)) { onOpen(agent.id); return } selectAgent(agent) }}><GroupFace id={agent?.id ?? `${mark.id}:${index}`} preset={agent?.preset ?? preset} status={agent?.status} /></button>
            })}
            <span className="dm-count agents"><GroupSeal count={mark.presets.length} /></span>
          </div>
        </div>
        <div className="dm-folder"><div className="dm-folder-view" /><div className={`dm-ov-layer${mode === 'agent' ? ' on' : ''}`} onPointerEnter={holdCard} onPointerLeave={leaveCard} onClick={(event) => { if ((event.target as Element).closest('button, input, textarea, form, a')) return; if (selected) onOpen(selected.id, true) }}>{mode === 'agent' && selected && <EmbeddedCard agent={selected} items={cardItems} onOpen={() => onOpen(selected.id, true)} onItem={showItem} />}</div><div className="dm-pocket" data-on={openFan || undefined} onClick={() => { if (itemsDoor) onOpenItems?.(front?.id, false) }}><span className="dm-title">{front?.title ?? ''}</span><span className="dm-count items">{items.length > 0 && <em>{artifacts.index + 1}/{items.length}</em>}{(mark.browsers ?? 0) > 0 && <span>▭{mark.browsers}</span>}{(mark.notes ?? 0) > 0 && <span>▤{mark.notes}</span>}</span></div></div>
        <div className={`dm-fan${artifacts.dragging ? ' dragging' : ''}${openFan ? ' open' : ''}`} data-on={openFan || undefined}
          onPointerEnter={(event) => { if (event.pointerType !== 'mouse') return; clearTimer(linger); openedBy.current = 'mouse' }}
          onPointerLeave={(event) => { if (event.pointerType !== 'mouse') return; if (openFan && openedBy.current === 'mouse') closeSoon() }}
          onPointerDown={(event) => { if (event.pointerType !== 'mouse') { touching.current = true; clearTimer(linger) }; artifacts.handlers.onPointerDown(event) }}
          onPointerMove={artifacts.handlers.onPointerMove}
          onPointerUp={(event) => { artifacts.handlers.onPointerUp(event); if (event.pointerType !== 'mouse') { touching.current = false; if (openFan) closeSoon() } }}
          onPointerCancel={(event) => { artifacts.handlers.onPointerCancel(); if (event.pointerType !== 'mouse') { touching.current = false; if (openFan) closeSoon() } }}
          onWheel={artifacts.handlers.onWheel} onClickCapture={artifacts.handlers.onClickCapture}
          onClick={() => { if (!openFan) showFan(pointer.current); else if (itemsDoor && front) onOpenItems?.(front.id, true) }}
        ><Fan items={items} total={known ? total : items.length} position={artifacts.pos} owner={`tile:${mark.id}`} /><div className="dm-fan-tied">{tied.map((agent) => <button key={agent.id} type="button" tabIndex={openFan ? 0 : -1} aria-label={`${agent.name}, ${agent.word}`} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); selectAgent(agent) }}><AgentFace id={agent.id} preset={agent.preset} status={agent.status} size={30} weight="mini" /></button>)}</div></div>
        {/* ONE REGION PER VIEW (owner, 2026-11-29: "所有 agents 相连区域连起来,所有
            artifacts 相连区域连起来,不要分好几块"). The name and the faces are one
            agents region; the deck and the pocket are one artifacts region. They
            are drawn, hovered and lit as two halves — the faces and the sheets
            inside them only lift as objects, never as extra boxes. */}
        <i className="dm-veil dm-veil-agents" aria-hidden="true" data-on={mode === 'agent' || undefined} />
        <i className="dm-veil dm-veil-arts" aria-hidden="true" data-on={openFan || undefined} />
      </section>
      <button type="button" className={`zv-door agents${itemsDoor ? '' : ' whole'}`} aria-current={open ? 'true' : undefined} aria-label={`Open ${mark.name} agents, ${plural(mark.presets.length, 'agent')}`} title={`${mark.name} · ${plural(mark.presets.length, 'agent')}`} onClick={() => onOpen()} />
      {itemsDoor && <button type="button" className="zv-door items" aria-label={`Open ${mark.name} artifacts, ${plural(mark.browsers ?? 0, 'browser')}, ${plural(mark.notes ?? 0, 'note')}`} title={`${mark.name} artifacts`} onClick={() => onOpenItems?.()} />}
    </div>
  )
}, sameTile)
