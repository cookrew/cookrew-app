import type { AgentRow } from '../agent-rows'
import { AgentFace, useAgentWord } from '../zoom/AgentFace'
import { inkStatusOfRow, statusWord, type InkStatus } from '../zoom/ink-status'
import { pagerEdge, pagerWindow, type DeckCard } from './deck'
import { SubagentHead } from './SubagentSheet'

/**
 * A NEIGHBOUR IN THE DECK, while it slides in (stage/deck.ts): its head and
 * its latest words, drawn from what the crew already holds. The real page
 * (a terminal, a transcript) mounts only once the card settles in front: two
 * mounted terminals would both mark replies read and both claim the pane.
 */
export function DeckPreview({ card, row, parentName, now }: { card: DeckCard; row: AgentRow | undefined; parentName: string; now: number }): React.JSX.Element {
  if (card.kind === 'sub') {
    return (
      <>
        <SubagentHead info={card.info} parentName={parentName} preset={row?.preset} nth={card.nth} of={card.of} now={now} />
        <div className="zv-fv-body cr-deck-preview-body">
          <p className="cr-deck-preview-brief">{card.info.description}</p>
          {card.info.latest && <p className="cr-deck-preview-line">{card.info.latest}</p>}
        </div>
      </>
    )
  }
  return row ? <AgentPreview row={row} /> : <div className="cr-stage-wait">No agent here yet</div>
}

function AgentPreview({ row }: { row: AgentRow }): React.JSX.Element {
  const status = inkStatusOfRow(row.phase, row.unread)
  const shown = useAgentWord(row.id, status, statusWord(status))
  const latest = row.turn?.latest?.full ?? row.turn?.latest?.text ?? null
  return (
    <>
      <header className="zv-fv-head">
        <span className="zv-fv-ink" aria-hidden="true">
          <AgentFace id={row.id} preset={row.preset} orch={row.orch} status={status} weight="large" />
        </span>
        <span className="zv-fv-who">
          <b>{row.name}</b>
          <small>
            <span className={`zv-fv-state ${shown.tone}`}>{shown.word}</span>
          </small>
        </span>
      </header>
      <div className="zv-fv-body cr-deck-preview-body">
        {row.turn?.ask && <p className="cr-deck-preview-ask">{row.turn.ask}</p>}
        <p className="cr-deck-preview-line">{latest ?? 'Nothing said yet.'}</p>
      </div>
    </>
  )
}

/**
 * WHERE YOU ARE IN THE DECK (owner, 2026-11-29: "optimise the dots"). One dot
 * per agent in its own state (ink-status.ts: red needs you, a turning red arc
 * working, amber an unread reply, faded offline), the one in front a pill;
 * its subagents as beads hung after it (red running, ink returned, broken
 * failed). A long crew shows a window round the front, its cut edges
 * shrinking, and the count beside it. Each dot is a 24 px target for a thumb,
 * drawn small; hovering names it. The arrows (desktop) turn one card.
 */
export function DeckPager({
  deck,
  at,
  names,
  statusOf,
  onGo,
  onStep
}: {
  deck: readonly DeckCard[]
  at: number
  names: ReadonlyMap<string, string>
  statusOf: (id: string) => InkStatus
  onGo: (i: number) => void
  onStep: (by: -1 | 1) => void
}): React.JSX.Element {
  const label = (c: DeckCard): string => (c.kind === 'agent' ? names.get(c.id) ?? 'Agent' : `${names.get(c.parent) ?? 'Agent'} › ${c.info.type}`)
  const groups: { owner: number; subs: number[] }[] = []
  deck.forEach((c, i) => {
    if (c.kind === 'agent') groups.push({ owner: i, subs: [] })
    else groups[groups.length - 1]?.subs.push(i)
  })
  const current = Math.max(0, groups.findIndex((g) => g.owner === at || g.subs.includes(at)))
  const win = pagerWindow(groups.length, current, PHONE ? 7 : 11)
  return (
    <nav className="cr-deck-pager" aria-label="Agents">
      <button type="button" className="cr-deck-arrow" onClick={() => onStep(-1)} disabled={at === 0} title="Previous (⌥[ or swipe)" aria-label="Previous">
        ‹
      </button>
      <span className="cr-deck-dots">
        {groups.slice(win.from, win.to).map((g, k) => {
          const owner = deck[g.owner]
          const id = owner.kind === 'agent' ? owner.id : ''
          const edge = pagerEdge(win.from + k, win, groups.length)
          return (
            <span key={owner.key} className={`cr-deck-group edge-${edge}${g.subs.length > 0 ? ' has-subs' : ''}`}>
              <button type="button" className={`cr-deck-pip agent ${statusOf(id)}${at === g.owner ? ' on' : ''}`} onClick={() => onGo(g.owner)} data-name={label(owner)} aria-label={label(owner)} aria-current={at === g.owner} />
              {edge === 0 &&
                g.subs.map((i) => {
                  const c = deck[i]
                  const state = c.kind === 'sub' ? c.info.state : 'running'
                  return <button type="button" key={c.key} className={`cr-deck-pip sub ${state}${at === i ? ' on' : ''}`} onClick={() => onGo(i)} data-name={label(c)} aria-label={label(c)} aria-current={at === i} />
                })}
            </span>
          )
        })}
      </span>
      <button type="button" className="cr-deck-arrow" onClick={() => onStep(1)} disabled={at === deck.length - 1} title="Next (⌥] or swipe)" aria-label="Next">
        ›
      </button>
      {groups.length > win.to - win.from && (
        <span className="cr-deck-count" aria-hidden="true">
          {current + 1}/{groups.length}
        </span>
      )}
    </nav>
  )
}

/** A phone shows fewer dots; read once, as the deck's other touch rules are. */
export const PHONE = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 700px)').matches

/** The bar's slot in an agent's full view: where you are, now that the agent stands on its own card. */
export function WorkspaceRoute({ name, count, what }: { name: string; count: number; what: 'agent' | 'artifact' }): React.JSX.Element {
  return (
    <span className="cr-route-who cr-route-ws" title={name}>
      <b>{name}</b>
      <small>
        <span>
          {count} {what}
          {count === 1 ? '' : 's'}
        </span>
      </small>
    </span>
  )
}
