import { useEffect, useState } from 'react'
import { cookrew } from '../api'
import type { BrowserHandoff, HandBack } from '../../../shared/browser-handoff'
import './bar-handoffs.css'

/**
 * "NEEDS YOU IN THE BROWSER" (owner 12-08, after Kumomado's handoff): an agent
 * left a browser card on a page only the person should act on, and waits
 * (cookrew browser handoff). The HITL bar holds one row per handoff, above its
 * groups, on the desktop and the console alike: who asks, in which card, what
 * to do; Open takes the person to the card (on a phone at the phone's size),
 * Done and Decline hand it back. The same three live on the card itself
 * (HandoffBar), for the person already in it.
 */

/** The open handoffs, live from the machine; none on a machine that has no handoffs. */
export function useBrowserHandoffs(): readonly BrowserHandoff[] {
  const [list, setList] = useState<readonly BrowserHandoff[]>([])
  useEffect(() => {
    let alive = true
    cookrew().browserHandoffs?.().then((first) => { if (alive) setList(first) }).catch(() => {})
    const off = cookrew().onBrowserHandoffs?.((next) => { if (alive) setList(next) })
    return () => { alive = false; off?.() }
  }, [])
  return list
}

function useHandBack(): HandState {
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const hand = (cardId: string, outcome: HandBack): void => {
    const api = cookrew()
    if (!api.handBack) return
    setBusy(cardId)
    setFailed(null)
    api.handBack(cardId, outcome)
      .then((r) => { if (!r.ok) setFailed(cardId) })
      .catch(() => setFailed(cardId))
      .finally(() => setBusy(null))
  }
  return { busy, failed, hand }
}

const ago = (at: number): string => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  return s < 60 ? 'now' : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`
}

interface HandState {
  readonly busy: string | null
  readonly failed: string | null
  readonly hand: (cardId: string, outcome: HandBack) => void
}

/** The bar's rows, drawn from a list: no hooks, so a test draws it as it is. */
export function HandoffRows({ handoffs, workspaceId, onOpen, busy, failed, hand }: HandState & {
  handoffs: readonly BrowserHandoff[]
  workspaceId: string | null
  onOpen: (handoff: BrowserHandoff) => void
}): JSX.Element | null {
  if (handoffs.length === 0) return null
  return (
    <section className="zv-handoffs" role="region" aria-label="Agents waiting for you in a browser" data-count={handoffs.length}>
      {handoffs.map((h) => (
        <article key={h.id} className="zv-handoff" data-card={h.cardId} data-here={h.workspaceId === workspaceId}>
          <span className="zv-handoff-lock" aria-hidden="true">⇄</span>
          <div className="zv-handoff-words">
            <b>{h.agentName}</b> needs you in <b>{h.cardName}</b>
            <span className="zv-handoff-reason">{h.reason}</span>
            <span className="zv-handoff-meta">{ago(h.startedAt)}{failed === h.cardId ? ' · not handed back, try again' : ''}</span>
          </div>
          <div className="zv-handoff-acts">
            <button type="button" className="zv-handoff-open" onClick={() => onOpen(h)}>Open browser</button>
            <button type="button" disabled={busy === h.cardId} onClick={() => hand(h.cardId, 'done')} title="I did it: give the browser back to the agent">Done</button>
            <button type="button" disabled={busy === h.cardId} onClick={() => hand(h.cardId, 'declined')} className="zv-handoff-no">Decline</button>
          </div>
        </article>
      ))}
    </section>
  )
}

export function BarHandoffs({ workspaceId, onOpen }: {
  workspaceId: string | null
  /** To the card: in this workspace, full; in another, a jump to it. */
  onOpen: (handoff: BrowserHandoff) => void
}): JSX.Element | null {
  const handoffs = useBrowserHandoffs()
  return <HandoffRows handoffs={handoffs} workspaceId={workspaceId} onOpen={onOpen} {...useHandBack()} />
}

/** The card's own bar, drawn from a handoff: no hooks. */
export function HandoffBarView({ handoff: h, busy, failed, hand }: HandState & { handoff: BrowserHandoff | undefined }): JSX.Element | null {
  if (!h) return null
  return (
    <div className="cr-handoff-bar" role="status" data-card={h.cardId}>
      <span className="cr-handoff-text"><b>{h.agentName}</b> is waiting: {h.reason}{failed === h.cardId ? ' · not handed back, try again' : ''}</span>
      <button type="button" disabled={busy === h.cardId} onClick={() => hand(h.cardId, 'done')}>Done · hand back</button>
      <button type="button" disabled={busy === h.cardId} onClick={() => hand(h.cardId, 'declined')} className="cr-handoff-no">Decline</button>
    </div>
  )
}

/** On the browser card itself: the person is in it, so only the reason and the hand-back. */
export function HandoffBar({ cardId }: { cardId: string }): JSX.Element | null {
  const handoffs = useBrowserHandoffs()
  return <HandoffBarView handoff={handoffs.find((x) => x.cardId === cardId)} {...useHandBack()} />
}
