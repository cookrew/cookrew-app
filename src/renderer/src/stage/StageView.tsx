// THE STAGE: canvas and board as one view (2026-10-30), showing the loaded
// workspace. Its devices and workspaces levels went with the levels code
// (2026-10-31); another workspace is reached by switching to it.
//
// One card, the whole width: an agent's terminal (the zoomed view the canvas
// had) or a browser or note itself. With nothing picked, it follows what needs
// you (stage-pick.ts). The side columns are retired (2026-10-30): the agents
// and the browsers and notes ride over every page as pets instead (pets/),
// on the bed this view keeps clear along its bottom. There is no canvas under
// it any more either: it is not rendered, so it costs nothing.
import { modalOpen } from '../modal-open'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { activeBrowserTab, type CanvasNode, type TerminalNodeData, type WorkspaceState } from '../../../shared/model'
import { attachView, useAttachView } from '../attach-view'
import { NO_ATTACHMENTS, SideTabsContext, type AttachmentIndex } from '../terminal-attachments'
import { HeadToolsContext } from '../head-tools'
import type { Crew } from './crew-rows'
import { diffPopped, pickBackground, railOrder, type PoppedItem, type StageItem } from './stage-pick'
import { firstLine, hostPath, ownersOf, stageSelect, useStageSelection, type StageItemCard } from './stage-select'
import { StageItemPane } from './StageItemPane'
import { StageTerminal } from './StageTerminal'
import { AgentArtifacts } from './AgentArtifacts'
import './stage.css'
import { zoomStore } from '../zoom/zoom-store'
import { AgentAvatar } from '../nodes/AgentAvatar'
import { inkStatusOfRow, statusWord } from '../zoom/ink-status'
import { AgentFace, useAgentWord } from '../zoom/AgentFace'
import { useSubagentsOf } from '../subagent-store'
import type { SubagentInfo } from '../../../shared/subagents'
import { deckIndexOf, deckOf, neighbourAfterRemoval, sheetPose } from './deck'
import { useDeckSwipe } from './use-deck-swipe'
import { SubagentSheet } from './SubagentSheet'
import { DeckPager, DeckPreview, WorkspaceRoute } from './DeckParts'
import './deck.css'
import { itemInitial } from '../zoom/zoom-model'
import '../zoom/full-views.css'
import { RemoteDeskButton } from '../zoom/ViewTools'
import { useFullRouteSlot } from '../route-slot'
import { NameHost } from '../zoom/NameEdit'
import { CardRoomTools } from '../room-chat/CardRoomTools'

/** How many of each kind an agent carries, for the head. */
const tally = (list: readonly { kind: string }[]): { browsers: number; notes: number } => ({
  browsers: list.filter((a) => a.kind === 'browser').length,
  notes: list.filter((a) => a.kind === 'note').length
})

const NO_NODES: readonly CanvasNode[] = []
const NO_SUBS: readonly SubagentInfo[] = []
/** A finger renames the agent with one tap on its name, as the phone's bar did; a mouse double-clicks (NameEdit.tsx). */
const TOUCH = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

/** A pop older than this has been seen, or missed: it no longer takes the stage. */
const POP_FRESH_MS = 10 * 60_000

export interface StageShowing {
  /** Null when the card in the middle is a browser or note. */
  terminalId: string | null
  /** You zoomed into it (the route names it); else it is the workspace level's pick. */
  zoomed: boolean
  name: string
  workspaceName: string
}

export function StageView({
  workspace,
  workspaceId,
  terminals,
  attachIndex,
  crew,
  onShowing,
  onDelete
}: {
  workspace: WorkspaceState | null
  /** The loaded workspace's id: a switch is a first look, not a burst of new cards. */
  workspaceId: string | null
  terminals: readonly TerminalNodeData[]
  attachIndex: AttachmentIndex
  /** The crew, read once in App (crew-rows.ts · useCrew): the same the zoom and the agent group draw. */
  crew: Crew
  /** The agent on the stage, for the dock's composer and the route. */
  onShowing: (showing: StageShowing | null) => void
  /** Remove an agent from its card's corner: the app's own confirm dialog asks first (App · requestClose). */
  onDelete?: (id: string) => void
}): React.JSX.Element {
  const { now } = crew
  const selection = useStageSelection()
  const popped = usePopped(workspace, workspaceId, attachIndex)
  const owners = useMemo(() => ownersOf(attachIndex), [attachIndex])

  // The workspace's agents: the crew (one row per terminal card, a quiet row
  // for one the roster has not caught up with), in rail order.
  const agents = useMemo(() => railOrder(crew.crew), [crew.crew])
  const faces = useMemo(() => new Map(agents.map((r) => [r.id, r])), [agents])

  // Newest first: nodes are kept in creation order.
  const items = useMemo<StageItemCard[]>(() => {
    const out: StageItemCard[] = []
    for (const n of [...(workspace?.nodes ?? [])].reverse()) {
      if (n.kind === 'browser') {
        const tab = activeBrowserTab(n)
        out.push({ id: n.id, kind: 'browser', title: tab.title?.trim() || n.name, sub: hostPath(tab.url), owners: owners.get(n.id) ?? [], attachment: { kind: 'browser', node: n } })
      } else if (n.kind === 'note') {
        out.push({ id: n.id, kind: 'note', title: n.name, sub: firstLine(n.content ?? ''), owners: owners.get(n.id) ?? [], attachment: { kind: 'note', node: n } })
      }
    }
    return out
  }, [workspace, owners])

  const fresh = useMemo(() => popped.filter((p) => now - p.at < POP_FRESH_MS), [popped, now])
  const pin = selection.kind === 'agent' ? { terminalId: selection.id, item: null } : null
  const target = useMemo(() => (selection.kind === 'item' ? null : pickBackground(agents, fresh, pin)), [selection, agents, fresh, pin?.terminalId])
  const pickedItem = selection.kind === 'item' ? (items.find((i) => i.id === selection.id) ?? null) : null
  // The selection outlived its card (deleted, or another workspace loaded): follow again.
  useEffect(() => {
    if (selection.kind === 'item' && pickedItem === null) stageSelect.clear()
  }, [selection, pickedItem])

  const view = useAttachView()
  // The head's tools (head-tools.ts): the transcript's toggle, then NOTE+ and BROWSER+.
  const [lookSlot, setLookSlot] = useState<HTMLElement | null>(null)
  const [makeSlot, setMakeSlot] = useState<HTMLElement | null>(null)

  const shown = target ? (faces.get(target.terminalId) ?? null) : null
  // The head's word says what its face draws (ink-status.ts · statusWord), and
  // "waiting for N subagents" while it is parked on them (AgentFace.tsx).
  const shownStatus = shown ? inkStatusOfRow(shown.phase, shown.unread) : 'idle'
  const shownWord = useAgentWord(shown?.id ?? '', shownStatus, statusWord(shownStatus))

  // THE DECK (deck.ts · owner, 2026-11-29): every agent in the crew's own
  // order, each one's subagents this turn dealt after it, paged sideways. The
  // card in front is the agent picked (stageSelect), or one of its subagents.
  const crewIds = useMemo(() => crew.crew.map((r) => r.id), [crew.crew])
  const crewSubs = useSubagentsOf(crewIds)
  const deck = useMemo(() => deckOf(crewIds, (id) => crewSubs[id] ?? NO_SUBS), [crewIds, crewSubs])
  const names = useMemo(() => new Map(crew.crew.map((r) => [r.id, r.name])), [crew.crew])
  const rowOf = useMemo(() => new Map(crew.crew.map((r) => [r.id, r])), [crew.crew])
  const [subPick, setSubPick] = useState<{ parent: string; agentId: string } | null>(null)
  const parentAt = target ? deckIndexOf(deck, { kind: 'agent', id: target.terminalId }) : -1
  const viewing = subPick !== null && target !== null && subPick.parent === target.terminalId ? subPick : null
  // A subagent card that left the deck (its turn is over) hands the front back to its agent.
  const subAt = viewing ? deckIndexOf(deck, { kind: 'sub', ...viewing }) : -1
  const paged = parentAt >= 0
  const at = subAt >= 0 ? subAt : Math.max(0, parentAt)
  // The card it stood on has left the deck: let the pick go, so Esc is the full view's again.
  useEffect(() => {
    if (subPick !== null && subAt < 0) setSubPick(null)
  }, [subPick, subAt])
  // Read at the moment a card is picked, never from the render that started the slide.
  const latest = useRef({ deck, shownId: target?.terminalId ?? null })
  latest.current = { deck, shownId: target?.terminalId ?? null }
  const goCard = useCallback((i: number) => {
    const card = latest.current.deck[i]
    if (!card) return
    const agent = card.kind === 'agent' ? card.id : card.parent
    setSubPick(card.kind === 'sub' ? { parent: card.parent, agentId: card.agentId } : null)
    if (latest.current.shownId === agent) return
    // The same full view showing the next agent: no crossfade, no step on the way back (zoom-store.ts).
    stageSelect.set({ kind: 'agent', id: agent })
    zoomStore.pageAgent(agent)
  }, [])
  const onSettle = useCallback(
    (fromKey: string, step: -1 | 1) => {
      const from = latest.current.deck.findIndex((c) => c.key === fromKey)
      if (from >= 0) goCard(from + step)
    },
    [goCard]
  )
  const swipe = useDeckSwipe(deck[at]?.key ?? '', at, paged ? deck.length : 1, onSettle)
  const statusOf = useCallback((id: string) => {
    const row = rowOf.get(id)
    return row ? inkStatusOfRow(row.phase, row.unread) : 'idle'
  }, [rowOf])
  // THE ONE IN FRONT WAS DELETED (its card's ×, owner 2026-11-29): the next
  // agent in the crew comes forward, as a page turn would, rather than the
  // stage jumping to whichever agent needs you.
  const crewBefore = useRef(crewIds)
  useEffect(() => {
    const before = crewBefore.current
    crewBefore.current = crewIds
    if (selection.kind !== 'agent') return
    const next = neighbourAfterRemoval(before, crewIds, selection.id)
    if (next === null) return
    stageSelect.set({ kind: 'agent', id: next })
    zoomStore.pageAgent(next)
  }, [crewIds, selection])
  const showing = pickedItem
    ? `\u0000${pickedItem.title}\u0000${workspace?.name ?? ''}\u0000z`
    : shown
      ? `${shown.id}\u0000${shown.name}\u0000${shown.workspaceName}\u0000${selection.kind === 'auto' ? '' : 'z'}`
      : null
  useEffect(() => {
    if (showing === null) return onShowing(null)
    const [terminalId, name, workspaceName, zoomed] = showing.split('\u0000')
    onShowing({ terminalId: terminalId || null, name, workspaceName, zoomed: zoomed === 'z' })
  }, [showing, onShowing])
  useEffect(() => () => onShowing(null), [onShowing])

  // The page's own way out (the terminal's Back, a browser's ✕): where this full
  // view was opened from, as the ‹ goes (zoom-store.ts · back).
  // Landing on another full view, the stage keeps showing: the zoom picks its card
  // (use-zoom-motion.ts), and following what needs you would flash another one first.
  const back = useCallback(() => {
    zoomStore.back('pane')
    if (zoomStore.get().full === null) stageSelect.clear()
  }, [])
  // You touched it: it stays. A new arrival waits on its card instead of
  // taking the middle from under your hands.
  const hold = (): void => {
    if (selection.kind === 'auto' && target) stageSelect.set({ kind: 'agent', id: target.terminalId })
  }

  // The full view wears the navigator's frame (zoom/full-views.css): a paper
  // panel with the agent's head on it, or the browser's or note's.
  const counts = tally(target ? (attachIndex.get(target.terminalId) ?? []) : [])
  // AN AGENT'S FULL VIEW ON A PHONE (owner, 2026-11-02): who it is goes up to
  // the bar (route-slot.ts), and the round ‹ steps aside for the bar's own ‹
  // (full-views.css reads the body's class). Above a phone CSS hides the copy.
  const routeSlot = useFullRouteSlot()
  const agentFull = !pickedItem && target !== null
  // ⌥[ ⌥] turn a card; Esc from a subagent's card goes back to its agent.
  // Never from a field or the live terminal, where those keys are typing.
  const { step } = swipe
  useEffect(() => {
    if (!agentFull || !paged) return
    const onKey = (e: KeyboardEvent): void => {
      if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable="true"], .xterm')) return
      if (e.key === 'Escape' && viewing !== null && subAt >= 0 && !modalOpen()) {
        e.preventDefault()
        e.stopPropagation()
        setSubPick(null)
        return
      }
      if (!e.altKey || e.metaKey || e.ctrlKey) return
      if (e.code === 'BracketRight') step(1)
      else if (e.code === 'BracketLeft') step(-1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [agentFull, paged, viewing, subAt, step])
  useEffect(() => {
    if (!agentFull) return
    document.body.classList.add('cr-full-agent')
    return () => document.body.classList.remove('cr-full-agent')
  }, [agentFull])
  return (
    <div className="cr-stage-view bedded" data-why={pickedItem ? 'item' : (target?.why ?? 'none')}>
      <div className="cr-stage-main" onPointerDownCapture={hold} onKeyDownCapture={hold}>
        {pickedItem ? (
          <div className="zv-fullview item">
            <header className="zv-fv-head">
              <span className={`zv-fv-face ${pickedItem.kind}`} aria-hidden="true">
                {itemFaceLetter(pickedItem)}
              </span>
              <span className="zv-fv-who">
                {/* A note's title is its name: a double-click renames it. A browser's is its page's. */}
                {pickedItem.kind === 'note' ? <NameHost key={pickedItem.id} id={pickedItem.id} name={pickedItem.title} /> : <b>{pickedItem.title}</b>}
                <small>{pickedItem.kind} · {pickedItem.sub}</small>
              </span>
              <span className="zv-fv-used">
                <em>used by</em>
                {pickedItem.owners.length === 0 && <i>no agent</i>}
                {pickedItem.owners.slice(0, 4).map((id) => {
                  const row = faces.get(id)
                  return row ? (
                    <i key={id} title={row.name}>
                      <AgentAvatar id={row.id} orch={row.orch} preset={row.preset} status={inkStatusOfRow(row.phase, row.unread)} />
                      {row.name}
                    </i>
                  ) : null
                })}
              </span>
            </header>
            <StageItemPane key={pickedItem.id} item={pickedItem} onClose={back} />
          </div>
        ) : target ? (
          <div className="zv-fullview agent">
            {/* The bar says where you are; who it is stands on the card (owner, 2026-11-29). */}
            {routeSlot && createPortal(<WorkspaceRoute name={shown?.workspaceName ?? ''} agents={crew.crew.length} />, routeSlot)}
            <div className={`cr-deck${swipe.dragging ? ' dragging' : ''}`} {...(paged ? swipe.handlers : {})}>
            {/* One element per agent (keyed): when a page turn hands the front to the next
                agent, its real card mounts where the slide left it, in the middle. A single
                element reused for every agent stood one card to the left (the old agent,
                slid out) and its transition carried it back in: the bounce from the left
                after the card had already arrived (owner, 2026-11-29 recording). */}
            <section key={target.terminalId} className="cr-deck-sheet zv-fv-card" style={sheetPose(paged ? parentAt - at + swipe.drag : 0)} aria-hidden={subAt >= 0 || undefined}>
            <header className="zv-fv-head">
              {shown && (
                <>
                  <span className="zv-fv-ink" aria-hidden="true">
                    <AgentFace id={shown.id} preset={shown.preset} orch={shown.orch} status={shownStatus} weight="large" />
                  </span>
                  <span className="zv-fv-who">
                    {/* A double-click on the name renames it in place; ⋯ → Rename opens the same field. */}
                    <NameHost key={shown.id} id={shown.id} name={shown.name} tap={TOUCH} menu />
                    <small>
                      <span className={`zv-fv-state ${shownWord.tone}`}>{shownWord.word}</span>
                      {counts.browsers > 0 && <span>{counts.browsers} browser{counts.browsers === 1 ? '' : 's'}</span>}
                      {counts.notes > 0 && <span>{counts.notes} note{counts.notes === 1 ? '' : 's'}</span>}
                      {counts.browsers + counts.notes === 0 && <span>nothing open</span>}
                    </small>
                  </span>
                </>
              )}
              {/* Over the sheet's top-right corner (owner, 2026-11-01). */}
              <span className="zv-fv-tools">
                {/* A shared card: its members and SHARE (room-chat/CardRoomTools.tsx); nothing on any other card. */}
                <CardRoomTools card={shown ? { id: shown.id, name: shown.name } : null} />
                <span className="zv-fv-tool-look" ref={setLookSlot} />
                <span className="zv-fv-tool-make" ref={setMakeSlot} />
                {/* This machine's remote desktop, as the view's toolbar has it at every stop (ViewTools.tsx). */}
                <RemoteDeskButton />
              </span>
              {/* Remove this agent, from the card's top-right corner (owner, 2026-11-29),
                  the crew card's × (zoom.css · .zv-del): the app's confirm dialog asks. */}
              {shown && onDelete && (
                <button type="button" className="cr-deck-del" title={`Remove ${shown.name}`} aria-label={`Remove ${shown.name}`} onClick={() => onDelete(shown.id)}>
                  ×
                </button>
              )}
            </header>
            {/* The terminal, and beside it on the same paper the agent's browsers
                and notes (AgentArtifacts.tsx): its own side tabs stay off. */}
            <div className="zv-fv-body">
              <SideTabsContext.Provider value={false}>
                <HeadToolsContext.Provider value={lookSlot}>
                  <StageTerminal
                    key={target.terminalId}
                    local={terminals.find((t) => t.id === target.terminalId) ?? null}
                    item={target.item}
                    onBack={back}
                  />
                </HeadToolsContext.Provider>
              </SideTabsContext.Provider>
              {shown && (
                <AgentArtifacts
                  agent={{ id: shown.id, name: shown.name }}
                  items={attachIndex.get(shown.id) ?? NO_ATTACHMENTS}
                  owners={owners}
                  nodes={workspace?.nodes ?? NO_NODES}
                  makeSlot={makeSlot}
                />
              )}
            </div>
            </section>
            {/* The subagent in front: its own transcript, read-only. Its agent's
                card stays mounted beside it, off the edge, untouched. */}
            {(() => {
              const card = subAt >= 0 ? deck[subAt] : undefined
              return card?.kind === 'sub' ? (
                <section key={card.key} className="cr-deck-sheet zv-fv-card is-sub" style={sheetPose(swipe.drag)}>
                  <SubagentSheet parent={card.parent} parentName={names.get(card.parent) ?? 'its agent'} preset={rowOf.get(card.parent)?.preset} info={card.info} nth={card.nth} of={card.of} now={now} onParent={() => goCard(parentAt)} />
                </section>
              ) : null
            })()}
            {/* The neighbours, ready to slide in: their heads and latest words only. */}
            {paged &&
              [at - 1, at + 1]
                .filter((i) => i >= 0 && i < deck.length && i !== parentAt && i !== subAt)
                .map((i) => {
                  const card = deck[i]
                  return (
                    <section key={card.key} className="cr-deck-sheet zv-fv-card cr-deck-preview" style={sheetPose(i - at + swipe.drag)} aria-hidden="true">
                      <DeckPreview card={card} row={rowOf.get(card.kind === 'agent' ? card.id : card.parent)} parentName={names.get(card.kind === 'agent' ? card.id : card.parent) ?? ''} now={now} />
                    </section>
                  )
                })}
            </div>
            {paged && deck.length > 1 && <DeckPager deck={deck} at={at} names={names} statusOf={statusOf} onGo={goCard} onStep={step} />}
          </div>
        ) : (
          <div className="cr-stage-wait">No agent here yet</div>
        )}
      </div>
    </div>
  )
}

/**
 * The letter on a browser's full-view head: its title's, as its card and its
 * coin draw it (zoom-model.ts · itemInitial). It once took the address's, so a
 * file:// page read "U" (for /Users) on the head and "D" on its card.
 */
export const itemFaceLetter = (item: { readonly kind: 'browser' | 'note'; readonly title: string }): string =>
  item.kind === 'note' ? '¶' : itemInitial(item.title)

/** The browsers and notes that appeared on the loaded canvas while the window was open. */
function usePopped(workspace: WorkspaceState | null, workspaceId: string | null, attachIndex: AttachmentIndex): readonly PoppedItem[] {
  const [known, setKnown] = useState<{ workspaceId: string; ids: ReadonlySet<string> } | null>(null)
  const [popped, setPopped] = useState<readonly PoppedItem[]>([])
  const items = useMemo<StageItem[]>(
    () => (workspace?.nodes ?? []).flatMap((n) => (n.kind === 'browser' || n.kind === 'note' ? [{ id: n.id, kind: n.kind }] : [])),
    [workspace]
  )
  useEffect(() => {
    if (!workspace || workspaceId === null) return
    const before = known !== null && known.workspaceId === workspaceId ? known.ids : null
    const { known: ids, popped: fresh } = diffPopped(before, items, () => null, Date.now())
    if (before === null || ids.size !== before.size || [...ids].some((id) => !before.has(id))) setKnown({ workspaceId, ids })
    if (fresh.length > 0) setPopped((now) => [...now.filter((p) => ids.has(p.id)), ...fresh])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace, workspaceId, items])
  // The agent a card is wired to, read now: the wire often lands a moment after the card.
  return useMemo(() => {
    const byItem = ownersOf(attachIndex)
    return popped.map((p) => ({ ...p, terminalId: byItem.get(p.id)?.[0] ?? null }))
  }, [popped, attachIndex])
}
