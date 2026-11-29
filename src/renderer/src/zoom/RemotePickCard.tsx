import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { choiceSig, staysOpen, type MenuAct } from '../../../shared/wait-choice'
import { AgentCardPlate, cardScaleStyle, useCardScale, type CardTitle } from './AgentCard'
import { WaitBrief, WaitReviewList, WaitRows, WaitSteps } from '../prompt/WaitChoices'
import { launchCheckRoute, launchFailureOf, menuCall, remoteAgentView, replyCall, sendRefusal, stopCall, trustCall, type RemoteCard } from './remote-machine'
import { TrustFolderContext, type TrustCardFolder } from './AgentFailure'
import type { LaunchFailure } from '../../../shared/launch-failure'
import { remoteDraft, setRemoteDraft, type RemoteMachineRef } from './remote-machine-store'
import { useFloatSpot, useOutsidePress } from './ShelfCard'
import { callRemote, useRemoteCards } from './use-remote-machine'
import { itemInitial } from './machine-view'
import { tintOf } from './zoom-layout'
import type { QuickReplyState } from './quick-reply'
import type { AgentView, ItemView } from './zoom-model'
import '../pets/pets.css'
import '../prompt/wait-choices.css'
import './agent-card.css'
import './remote-machine.css'
import './devices-agents.css'

/**
 * AN AGENT OF ANOTHER MACHINE, POPPED ON THE DEVICES STOP: THE SAME CARD AS
 * THIS MACHINE'S (owner, 2026-11-17: the agent the keys stand on pops its card
 * for a quick reply, across devices; 2026-11-28: every device's agents worked
 * as this one's, on the desktop and on the console). This machine's floating
 * card (AgentCard.tsx · AgentCardPlate, ShelfCard's classes and size): its
 * face opens the agent in full on that machine, its name, state and counts,
 * its latest reply, its browsers and notes, and the reply box. What differs is
 * only where the words come from and go: that machine's own card, read for as
 * long as this one is up, and its box sends as that machine's own box does
 * (the words to the agent, or into the menu's row for words). A menu it waits
 * on with rows to pick hangs under the card, with the same rows as this
 * machine's own (prompt/WaitChoices.tsx). The words are that machine's draft
 * for this agent, kept when the card goes.
 */

/** How long a sent reply's words stand in the card. */
const SENT_MS = 4000
/** How long a picked row stands filled before the next read shows what the agent did. */
const FILL_MS = 600

/**
 * Replies on their way, by machine and agent: not the mounted card's, which the keys can
 * leave and come back to before an answer lands (a second Enter must not send it again).
 */
const inFlight = new Set<string>()
/** Cards to tell when a send settles: one that came back meanwhile shows the draft as it is now. */
const settled = new Set<(key: string) => void>()

/** That machine's browsers and notes as the card's thumbnails draw them (page-parts.tsx · Page). */
const itemsOf = (card: RemoteCard | null, agent: string): ItemView[] =>
  (card?.items ?? []).map((item) => ({
    id: item.id,
    kind: item.kind,
    title: item.title,
    host: item.host,
    doc: null,
    tint: item.tint || tintOf(item.id),
    initial: item.initial || itemInitial(item.title),
    line: '',
    owners: [agent]
  }))

/** The reply box's state, for an agent on another machine: its draft there, and a send through that machine. */
function useRemoteReply(machine: RemoteMachineRef, agent: AgentView, card: RemoteCard | null, answering: boolean, refresh: () => void): QuickReplyState {
  const flightKey = `${machine.id}|${agent.id}`
  const [draft, setDraft] = useState(() => remoteDraft(machine.id, agent.id))
  const [sent, setSent] = useState<string | null>(null)
  useEffect(() => {
    const hear = (key: string): void => {
      if (key === flightKey) setDraft(remoteDraft(machine.id, agent.id))
    }
    settled.add(hear)
    return () => void settled.delete(hear)
  }, [flightKey, machine.id, agent.id])
  useEffect(() => {
    if (sent === null) return undefined
    const timer = window.setTimeout(() => setSent(null), SENT_MS)
    return () => window.clearTimeout(timer)
  }, [sent])
  return {
    draft,
    setDraft: (text) => {
      setDraft(text)
      setRemoteDraft(machine.id, agent.id, text)
    },
    sent,
    send: async () => {
      const text = remoteDraft(machine.id, agent.id).trim()
      if (!text || inFlight.has(flightKey)) return null
      // Its card not read yet: still asking, or that machine said nothing back.
      if (card === null) return answering ? `Asking ${machine.name}… Your words are still here.` : `${machine.name} isn’t answering. Your words are still here.`
      const call = replyCall(card, text)
      // A menu with no row for words takes none: its rows under the card answer it.
      if (call === null) return `Answer ${agent.name}’s menu with its rows.`
      inFlight.add(flightKey)
      try {
        const refusal = sendRefusal(await callRemote(machine.id, 'POST', call.route, call.body), machine.name)
        if (refusal) return refusal
        // Out of the draft whichever card is up now (settled tells it).
        setRemoteDraft(machine.id, agent.id, '')
        setSent(text)
        refresh()
        return null
      } finally {
        inFlight.delete(flightKey)
        for (const hear of settled) hear(flightKey)
      }
    }
  }
}

/**
 * WHY IT CANNOT START, as that machine says (its launch-check), for a card that
 * is not running: the block this machine's own card draws, its fix and its
 * Trust this folder (AgentFailure.tsx), answered there. Asked again after a
 * trust, and whenever the card's state moves. Null while it can start, or
 * while that machine has not said.
 */
function useRemoteLaunch(machine: RemoteMachineRef, agent: string, resting: boolean): { failure: LaunchFailure | null; trust: TrustCardFolder } {
  const [failure, setFailure] = useState<LaunchFailure | null>(null)
  const ask = useCallback(async (): Promise<LaunchFailure | null> => {
    const answer = await callRemote(machine.id, 'GET', launchCheckRoute(agent))
    const found = answer.status >= 200 && answer.status < 300 && 'body' in answer ? launchFailureOf(answer.body) : null
    setFailure(found)
    return found
  }, [machine.id, agent])
  useEffect(() => {
    if (!resting) return setFailure(null)
    void ask()
    return undefined
  }, [resting, ask])
  const trust = useCallback<TrustCardFolder>(
    async (id) => {
      const call = trustCall({ id })
      const answer = await callRemote(machine.id, 'POST', call.route, call.body)
      const refusal = sendRefusal(answer, machine.name)
      if (refusal) throw new Error(refusal)
      const body = 'body' in answer && typeof answer.body === 'object' && answer.body !== null ? (answer.body as { outcome?: unknown }) : {}
      return { outcome: typeof body.outcome === 'string' ? body.outcome : 'failed', failure: await ask() }
    },
    [machine.id, machine.name, ask]
  )
  return { failure, trust }
}

/**
 * What hangs under the card, answered on that machine: Stop while the agent works (Esc, as that
 * machine's own card sends it), the menu it waits on with the same rows as this machine's own.
 * Measured with the card where it floats (ShelfCard.tsx · useFloatSpot, `.zv-pick-under`).
 */
export function RemoteUnder({ machine, card, onSent }: { machine: RemoteMachineRef; card: RemoteCard; onSent: () => void }): React.JSX.Element | null {
  const qid = useId()
  const [sent, setSent] = useState<{ sig: string; index: number; at: number } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const busy = useRef(false)
  const choice = card.choice
  useEffect(() => {
    if (note === null) return undefined
    const timer = window.setTimeout(() => setNote(null), SENT_MS)
    return () => window.clearTimeout(timer)
  }, [note])
  const working = card.status === 'working'
  if (!choice && !working) return null
  /** One send at a time; why it did not land, in words. */
  const deliver = (call: { route: string; body?: Record<string, unknown> }, failed: () => void): void => {
    if (busy.current) return
    busy.current = true
    void callRemote(machine.id, 'POST', call.route, call.body)
      .then((answered) => {
        const refusal = sendRefusal(answered, machine.name)
        if (refusal) {
          failed()
          setNote(refusal)
        }
        onSent()
      })
      .finally(() => {
        busy.current = false
      })
  }
  const shownSent = choice && sent && sent.sig === choiceSig(choice) && Date.now() - sent.at < FILL_MS * 4 ? sent.index : null
  const answer = (act: MenuAct, index: number): void => {
    if (!choice || busy.current) return
    if (act.kind === 'row' && !staysOpen(choice.options[index])) setSent({ sig: choiceSig(choice), index, at: Date.now() })
    deliver(menuCall(card, choice, act), () => setSent(null))
  }
  return (
    <div className={`zv-pick-under${choice ? ' zv-pick-menu rm-menu' : ''}`} role="group" aria-labelledby={choice ? qid : undefined} aria-label={choice ? undefined : `${card.name} on ${machine.name}`} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      {choice && (
        <>
          <p className="wc-q" id={qid}>{choice.question}</p>
          <WaitSteps choice={choice} onStep={(dir) => answer({ kind: 'step', dir }, -1)} />
          <WaitBrief choice={choice} />
          <WaitReviewList choice={choice} />
          <WaitRows view={{ choice, sent: shownSent }} onAnswer={(index) => answer(index === choice.escIndex ? { kind: 'esc' } : { kind: 'row', index }, index)} />
        </>
      )}
      {working && !choice && (
        <button type="button" className="zv-pick-stop" onClick={() => deliver(stopCall(card), () => undefined)}>
          Stop {card.name}
        </button>
      )}
      {note && <p className="rm-note failed" role="alert">{note}</p>}
    </div>
  )
}

export function RemotePickCard({ machine, workspace, agent, anchor, onOpen, onItem, onOutside, onClose }: {
  machine: RemoteMachineRef
  workspace: string
  /** The agent as the fleet seats it: drawn until the card itself is read. */
  agent: AgentView
  anchor: HTMLElement | null
  /** Into that machine, at this agent in full. */
  onOpen: () => void
  /** Into that machine, at one of the agent's browsers or notes. */
  onItem: (itemId: string) => void
  onOutside: (target: EventTarget | null) => boolean
  onClose: () => void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const size = useCardScale()
  const { cards, answering, refresh } = useRemoteCards(machine.id, workspace, agent.id)
  const card = cards?.cards.find((one) => one.id === agent.id) ?? null
  // Placed again when what hangs under it comes or goes: it is measured with the card.
  const under = card?.choice ? `menu:${card.choice.id.length}:${card.choice.options.length}` : card?.status === 'working' ? 'stop' : ''
  const spot = useFloatSpot(box, anchor, size.scale, `${machine.id}|${agent.id}|${under}`)
  // Not running: that machine says why, if anything stands in its way (a folder Claude has not been told to trust…).
  const resting = (card?.status ?? agent.status) === 'offline'
  const launch = useRemoteLaunch(machine, agent.id, resting)
  const seen = card ? remoteAgentView(card) : agent
  const shown = launch.failure ? { ...seen, failure: launch.failure } : seen
  const items = useMemo(() => itemsOf(card, agent.id), [card, agent.id])
  const reply = useRemoteReply(machine, agent, card, answering, refresh)
  // Words typed for it keep it up, as this machine's card keeps a draft.
  useOutsidePress(box, () => remoteDraft(machine.id, agent.id).trim() !== '', onOutside, onClose)
  // A finished reply is read once its card is open, as on the machine itself.
  const seenDone = useRef<string | null>(null)
  useEffect(() => {
    if (card?.status !== 'done' || seenDone.current === card.id) return
    seenDone.current = card.id
    void callRemote(machine.id, 'POST', `api/terminal/${encodeURIComponent(card.id)}/seen`)
  }, [card?.status, card?.id, machine.id])
  // Its name as words: renaming is that machine's own, inside it.
  const title: CardTitle = { view: <span className="cr-name-text">{shown.name}</span>, hostProps: { title: `${shown.name} on ${machine.name}` } }

  return createPortal(
    <div
      ref={box}
      className={`cr-pet-card ag-ink ag-card zv-shelf-card zv-pick-card zv-pick-remote${shown.phase === 'waiting' ? ' needs' : ''}`}
      role="dialog"
      aria-label={`${agent.name}'s card on ${machine.name}`}
      data-machine={machine.id}
      style={{ ...cardScaleStyle(size), ...(spot ? { left: spot.left, top: spot.top } : { left: 0, top: 0, visibility: 'hidden' }) }}
    >
      <TrustFolderContext.Provider value={launch.trust}>
        <AgentCardPlate agent={shown} items={items} title={title} reply={reply} attach={false} onOpen={onOpen} onItem={onItem} />
      </TrustFolderContext.Provider>
      {card && <RemoteUnder machine={machine} card={card} onSent={refresh} />}
    </div>,
    document.body
  )
}
