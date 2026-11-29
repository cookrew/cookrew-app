import { useEffect, useRef } from 'react'
import type { AgentRow } from '../agent-rows'
import { AgentFace, useAgentWord } from '../zoom/AgentFace'
import { inkStatusOfRow, statusWord } from '../zoom/ink-status'
import type { DeckCard } from './deck'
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
        <SubagentHead info={card.info} parentName={parentName} nth={card.nth} of={card.of} now={now} />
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
 * WHERE YOU ARE IN THE DECK: a ring per agent, its subagents as beads hung
 * after it (red running, ink returned, broken failed). A ring or a bead goes
 * straight to its card; the arrows (desktop) turn one.
 */
export function DeckPager({ deck, at, names, onGo, onStep }: { deck: readonly DeckCard[]; at: number; names: ReadonlyMap<string, string>; onGo: (i: number) => void; onStep: (by: -1 | 1) => void }): React.JSX.Element {
  // A long crew is wider than a phone: the row scrolls to keep the card shown in view.
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    const row = nav.current
    const pip = row?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!row || !pip || row.scrollWidth <= row.clientWidth) return
    row.scrollTo({ left: pip.offsetLeft - row.clientWidth / 2, behavior: 'smooth' })
  }, [at])
  const label = (c: DeckCard): string => (c.kind === 'agent' ? names.get(c.id) ?? 'Agent' : `${names.get(c.parent) ?? 'Agent'} › ${c.info.type}`)
  const groups: { owner: number; subs: number[] }[] = []
  deck.forEach((c, i) => {
    if (c.kind === 'agent') groups.push({ owner: i, subs: [] })
    else groups[groups.length - 1]?.subs.push(i)
  })
  return (
    <nav ref={nav} className="cr-deck-pager" aria-label="Agents">
      <button type="button" className="cr-deck-arrow" onClick={() => onStep(-1)} disabled={at === 0} title="Previous (⌥[)" aria-label="Previous">
        ‹
      </button>
      {groups.map((g) => (
        <span key={deck[g.owner].key} className={`cr-deck-group${g.subs.length > 0 ? ' has-subs' : ''}`}>
          <button type="button" className={`cr-deck-pip agent${at === g.owner ? ' on' : ''}`} onClick={() => onGo(g.owner)} title={label(deck[g.owner])} aria-label={label(deck[g.owner])} aria-current={at === g.owner} />
          {g.subs.map((i) => {
            const c = deck[i]
            const state = c.kind === 'sub' ? c.info.state : 'running'
            return <button type="button" key={c.key} className={`cr-deck-pip sub ${state}${at === i ? ' on' : ''}`} onClick={() => onGo(i)} title={label(c)} aria-label={label(c)} aria-current={at === i} />
          })}
        </span>
      ))}
      <button type="button" className="cr-deck-arrow" onClick={() => onStep(1)} disabled={at === deck.length - 1} title="Next (⌥])" aria-label="Next">
        ›
      </button>
    </nav>
  )
}

/** The bar's slot in an agent's full view: where you are, now that the agent stands on its own card. */
export function WorkspaceRoute({ name, agents }: { name: string; agents: number }): React.JSX.Element {
  return (
    <span className="cr-route-who cr-route-ws" title={name}>
      <b>{name}</b>
      <small>
        <span>
          {agents} agent{agents === 1 ? '' : 's'}
        </span>
      </small>
    </span>
  )
}
