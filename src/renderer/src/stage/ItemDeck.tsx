// A BROWSER'S OR A NOTE'S FULL VIEW, AS THE AGENT'S IS (owner, 2026-11-29:
// "can the browser and note full views be unified in design"). The same card:
// its head on its own paper (its face, its name and one line, who uses it, the
// round x in the corner that removes it), its page under the head, and the
// workspace's artifacts paged sideways with the same gesture and the same
// pager as the agents (deck.ts, use-deck-swipe.ts).
import type { AgentRow } from '../agent-rows'
import { useThumb } from '../activity-thumb-store'
import { AgentAvatar } from '../nodes/AgentAvatar'
import { inkStatusOfRow } from '../zoom/ink-status'
import { itemInitial } from '../zoom/zoom-model'
import { NameHost } from '../zoom/NameEdit'
import { pagerEdge, pagerWindow } from './deck'
import type { StageItemCard } from './stage-select'

/** How many faces "used by" draws before it counts the rest. */
const USED_FACES = 4

/** The letter on a browser's face: its title's, as its card and its coin draw it. A note's is ¶. */
export const itemFaceLetter = (item: { readonly kind: 'browser' | 'note'; readonly title: string }): string =>
  item.kind === 'note' ? '¶' : itemInitial(item.title)

/** One line under the name: a browser's address; a note says what it is (its words are on the page below). */
export const itemLine = (item: Pick<StageItemCard, 'kind' | 'sub'>): string => (item.kind === 'browser' ? item.sub || 'browser' : 'note')

export function ItemHead({
  item,
  faces,
  onAgent,
  onDelete,
  live = true
}: {
  item: StageItemCard
  faces: ReadonlyMap<string, AgentRow>
  /** Open the agent whose face was pressed (its full view). */
  onAgent?: (id: string) => void
  /** Remove it: the app's confirm dialog asks first. */
  onDelete?: (id: string) => void
  /** False on a neighbour sliding in: a picture of a head, nothing to press or rename. */
  live?: boolean
}): React.JSX.Element {
  const users = item.owners.flatMap((id) => {
    const row = faces.get(id)
    return row ? [row] : []
  })
  return (
    <header className="zv-fv-head cr-item-head">
      <span className={`zv-fv-face ${item.kind}`} aria-hidden="true">
        {itemFaceLetter(item)}
      </span>
      <span className="zv-fv-who">
        {/* A note's title is its name: a double-click renames it. A browser's is its page's. */}
        {live && item.kind === 'note' ? <NameHost key={item.id} id={item.id} name={item.title} /> : <b title={item.title}>{item.title}</b>}
        <small>
          <span>{itemLine(item)}</span>
        </small>
      </span>
      {users.length > 0 && (
        <span className="zv-fv-used cr-item-used" aria-label={`Used by ${users.map((u) => u.name).join(', ')}`}>
          {users.slice(0, USED_FACES).map((row) => (
            <button key={row.id} type="button" className="cr-item-user" title={`${row.name}: open`} disabled={!live || !onAgent} onClick={() => onAgent?.(row.id)}>
              <AgentAvatar id={row.id} orch={row.orch} preset={row.preset} status={inkStatusOfRow(row.phase, row.unread)} />
            </button>
          ))}
          {users.length > USED_FACES && <i>+{users.length - USED_FACES}</i>}
        </span>
      )}
      {live && onDelete && (
        <button type="button" className="cr-deck-del" title={`Remove ${item.title}`} aria-label={`Remove ${item.title}`} onClick={() => onDelete(item.id)}>
          ×
        </button>
      )}
    </header>
  )
}

/** A neighbour sliding in: its head, and a browser's last picture or a note's first words. */
export function ItemPreview({ item, faces }: { item: StageItemCard; faces: ReadonlyMap<string, AgentRow> }): React.JSX.Element {
  return (
    <>
      <ItemHead item={item} faces={faces} live={false} />
      <div className="zv-fv-body cr-deck-preview-body cr-item-preview">
        {item.kind === 'browser' ? <ItemStill id={item.id} /> : <p className="cr-deck-preview-line">{item.attachment.kind === 'note' ? item.attachment.node.content || 'Empty note.' : ''}</p>}
      </div>
    </>
  )
}

/** A browser's last picture, where its live page cannot follow a sliding card (it is a layer of its own). */
export function ItemStill({ id }: { id: string }): React.JSX.Element {
  const src = useThumb(id)
  return src ? <img className="cr-item-still" src={src} alt="" draggable={false} /> : <div className="cr-item-still empty" />
}

/**
 * WHERE YOU ARE AMONG THE ARTIFACTS: the agents' pager (DeckParts · DeckPager)
 * drawn for browsers and notes. A browser is a filled dot, a note a ring; the
 * one in front a pill; a long shelf shows a window round it with the count.
 */
export function ItemPager({ items, at, onGo, onStep, phone }: { items: readonly StageItemCard[]; at: number; onGo: (i: number) => void; onStep: (by: -1 | 1) => void; phone: boolean }): React.JSX.Element {
  const win = pagerWindow(items.length, at, phone ? 7 : 11)
  return (
    <nav className="cr-deck-pager" aria-label="Browsers and notes">
      <button type="button" className="cr-deck-arrow" onClick={() => onStep(-1)} disabled={at === 0} title="Previous (⌥[ or swipe)" aria-label="Previous">
        ‹
      </button>
      <span className="cr-deck-dots">
        {items.slice(win.from, win.to).map((item, k) => {
          const i = win.from + k
          return (
            <span key={item.id} className={`cr-deck-group edge-${pagerEdge(i, win, items.length)}`}>
              <button type="button" className={`cr-deck-pip item ${item.kind}${i === at ? ' on' : ''}`} onClick={() => onGo(i)} data-name={item.title} aria-label={item.title} aria-current={i === at} />
            </span>
          )
        })}
      </span>
      <button type="button" className="cr-deck-arrow" onClick={() => onStep(1)} disabled={at === items.length - 1} title="Next (⌥] or swipe)" aria-label="Next">
        ›
      </button>
      {items.length > win.to - win.from && (
        <span className="cr-deck-count" aria-hidden="true">
          {at + 1}/{items.length}
        </span>
      )}
    </nav>
  )
}
