import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RoomMessage } from '../../../../shared/room'
import { chatErrorSentence, type ChatError } from '../../../../shared/room-chat'
import { HandoffPreview } from './HandoffPreview'
import { ContextPanel, type PanelOpen } from './ContextPanel'
import { flyToAgents } from './handoff-motion'
import { refusalOf, roomWorkCopy } from './room-work-copy'
import { feedOf, mayDecide, mayStart, tasksOf, waitingOf, workCounts, type WorkMessage, type WorkRoom } from './room-work-model'
import { useWorkActions, type WorkActionApi } from './use-work-actions'
import { WorkCapsule, type PanelView } from './WorkCapsule'
import { WorkComposer } from './WorkComposer'
import { WorkFeed, type FeedActs } from './WorkFeed'
import { readDraft, writeDraft, type RoomWorkDraft } from './work-drafts'
import { WorkScopeContext, type WorkScope } from './work-context'
import './room-work.css'

export interface RoomWorkProps {
  readonly room: WorkRoom
  readonly messages: readonly WorkMessage[]
  readonly api: WorkActionApi
  /** The sandbox; null on the machine's own page (the owner's). */
  readonly deviceId: string | null
  /** The key the room is held under (room-chat-store.ts): drafts are kept per room. */
  readonly roomKey: string
  /** Who is looking, when the page knows it (the owner's page does: the room's owner). */
  readonly me: string | null
  /** A receipt the sandbox gave: into the room at once (RoomChatStore.heard). */
  readonly heard: (message: RoomMessage) => void
  /** Why the room cannot be reached or written just now; null when it can. */
  readonly stopped: ChatError | null
  /** The room is over for this person (ended, removed): read only. */
  readonly closed: boolean
  readonly lang?: 'zh' | 'en'
}

const PHONE = '(max-width: 720px)'
const isPhone = (): boolean => typeof window !== 'undefined' && window.matchMedia?.(PHONE).matches === true
/** A layout effect in a window; nothing in a static render (which has no scroll to keep). */
const useWindowLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
const FLASH_MS = 1600
const SAID_MS = 4000

/**
 * THE SHARED ROOM (gulpill: people jot, agents carry on). One conversation with
 * the capsule fixed at its top, the box at its foot, and the context beside it;
 * the same component for a member on another account's sandbox and for the
 * owner on their own. It reads only the room's real messages and their task
 * snapshots; every write is one `chatAction`, each sent once.
 */
export function RoomWorkView(props: RoomWorkProps): React.JSX.Element {
  const { room, messages, roomKey } = props
  const copy = useMemo(() => roomWorkCopy(props.lang), [props.lang])
  const actions = useWorkActions(props.api, props.deviceId, props.heard)
  const [draft, setDraftState] = useState<RoomWorkDraft>(() => readDraft(roomKey))
  const setDraft = useCallback(
    (next: (now: RoomWorkDraft) => RoomWorkDraft) =>
      setDraftState((now) => {
        const made = next(now)
        writeDraft(roomKey, made)
        return made
      }),
    [roomKey]
  )
  const [panel, setPanel] = useState<PanelOpen | null>(null)
  const [highlight, setHighlight] = useState<number | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [startKey, setStartKey] = useState(() => `start:${roomKey}:${Date.now().toString(36)}`)
  const feed = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const agentsEnd = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const handoffRef = useRef<HTMLButtonElement>(null)

  const sorted = useMemo(() => [...messages].sort((a, b) => a.id - b.id), [messages])
  const byId = useMemo(() => new Map(sorted.map((one) => [one.id, one])), [sorted])
  const tasks = useMemo(() => tasksOf(sorted), [sorted])
  const items = useMemo(() => feedOf(sorted, tasks), [sorted, tasks])
  const counts = workCounts(room, tasks)
  const waitingMine = waitingOf(tasks).some((view) => mayDecide(room, view.task, props.me))
  const canStart = mayStart(room) && !props.closed

  const jumpTo = useCallback((id: number) => {
    const target = feed.current?.querySelector<HTMLElement>(`[data-room-message="${id}"]`)
    if (!target) return
    if (isPhone()) setPanel(null)
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    target.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
    target.focus({ preventScroll: true })
    setHighlight(id)
  }, [])
  useEffect(() => {
    if (highlight === null) return undefined
    const timer = setTimeout(() => setHighlight(null), FLASH_MS)
    return () => clearTimeout(timer)
  }, [highlight])
  useEffect(() => {
    if (said === null) return undefined
    const timer = setTimeout(() => setSaid(null), SAID_MS)
    return () => clearTimeout(timer)
  }, [said])

  const open = useCallback((next: PanelOpen) => {
    const from = typeof document !== 'undefined' ? document.activeElement : null
    if (from instanceof HTMLElement && from !== document.body && !from.closest('.gp-panel')) opener.current = from
    setPanel(next)
  }, [])
  const closePanel = useCallback(() => {
    setPanel(null)
    const back = opener.current
    opener.current = null
    // The press that opened it may be gone (the waiting it counted was settled): the capsule takes the focus.
    const to = back?.isConnected ? back : agentsEnd.current
    to?.focus({ preventScroll: true })
  }, [])
  const togglePanel = (view: PanelView): void => (panel?.kind === view ? closePanel() : open({ kind: view }))
  const openArtifact = useCallback((taskId: string) => open({ kind: 'artifact', taskId, from: panel?.kind === 'artifact' ? panel.from : (panel?.kind ?? null) }), [open, panel])

  // A new line keeps the reader where they are, unless they were at the foot already.
  const atFoot = useRef(true)
  useWindowLayoutEffect(() => {
    const el = feed.current
    if (el && atFoot.current) el.scrollTop = el.scrollHeight
  }, [items.length])
  useEffect(() => {
    const el = feed.current
    if (!el) return undefined
    const onScroll = (): void => {
      atFoot.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  const scope: WorkScope = useMemo(() => ({ room, me: props.me, copy, actions, byId, jumpTo, openArtifact }), [room, props.me, copy, actions, byId, jumpTo, openArtifact])

  const record = (): void => {
    const text = draft.text.trim()
    const replyTo = draft.replyTo
    void actions.submit('record', () => ({ kind: 'record', text, ...(replyTo !== null ? { replyTo } : {}) })).then((answer) => {
      if (answer?.ok) setDraft((now) => ({ ...now, text: now.text.trim() === text ? '' : now.text, replyTo: null }))
    })
  }

  const firstAgent = room.workAgents?.[0]?.id ?? ''
  const beginHandoff = (ids: readonly number[]): void => {
    if (!canStart || ids.length === 0) return
    setDraft((now) => ({
      ...now,
      handoff: { ids, instruction: now.handoff?.instruction ?? '', agentId: now.handoff?.agentId || firstAgent, expected: now.handoff?.expected || copy.expectedDefault }
    }))
  }
  const handoff = draft.handoff
  const quotes = (handoff?.ids ?? []).flatMap((id) => {
    const one = byId.get(id)
    return one ? [one] : []
  })
  const startStatus = actions.status.get(startKey)
  const start = (): void => {
    if (handoff === null || quotes.length === 0) return
    const agent = room.workAgents?.find((one) => one.id === handoff.agentId)
    const instruction = handoff.instruction.trim()
    const sourceIds = quotes.map((one) => one.id)
    const from = [...document.querySelectorAll('.gp-handoff .gp-quote')]
    void actions
      .submit(startKey, (requestId) => ({ kind: 'start', requestId, sourceIds, agentId: handoff.agentId, instruction, expected: handoff.expected.trim() }))
      .then((answer) => {
        if (!answer?.ok) return
        flyToAgents(from, agentsEnd.current)
        setSaid(copy.handedTo(agent?.name ?? handoff.agentId))
        setDraft((now) => ({ ...now, selected: now.selected.filter((id) => !sourceIds.includes(id)), handoff: null }))
        setStartKey(`start:${roomKey}:${Date.now().toString(36)}`)
      })
  }
  const cancelHandoff = (): void => {
    setDraft((now) => ({ ...now, handoff: null }))
    actions.forget(startKey)
    handoffRef.current?.focus({ preventScroll: true })
  }

  const acts: FeedActs = {
    selected: new Set(draft.selected),
    canStart,
    onToggle: (id) => setDraft((now) => ({ ...now, selected: now.selected.includes(id) ? now.selected.filter((one) => one !== id) : [...now.selected, id] })),
    onHandoff: (id) => beginHandoff(draft.selected.includes(id) ? draft.selected : [id]),
    onReply: (message) => {
      setDraft((now) => ({ ...now, replyTo: message.id }))
      box.current?.focus()
    },
    onMention: (username) => {
      setDraft((now) => ({ ...now, text: now.text.includes(`@${username}`) ? now.text : `${now.text}${now.text && !now.text.endsWith(' ') ? ' ' : ''}@${username} ` }))
      box.current?.focus()
    }
  }

  const recordStatus = actions.status.get('record')
  const sentence =
    recordStatus?.kind === 'failed'
      ? refusalOf(copy, recordStatus.error, (other) => chatErrorSentence(other, room.owner))
      : props.stopped !== null
        ? chatErrorSentence(props.stopped, room.owner)
        : null

  return (
    <WorkScopeContext.Provider value={scope}>
      <section className={`gp-room${panel ? ' has-panel' : ''}`} aria-label={room.workspace}>
        <header className="gp-room-top">
          <WorkCapsule copy={copy} counts={counts} mine={waitingMine} open={panel === null || panel.kind === 'artifact' ? null : panel.kind} onOpen={togglePanel} agentsRef={agentsEnd} />
          <p className="gp-said" role="status" aria-live="polite">
            {said}
          </p>
        </header>
        <div className="gp-room-body">
          <div className="gp-room-main">
            <WorkFeed items={items} acts={acts} highlight={highlight} feedRef={feed} />
            {draft.selected.length > 0 && canStart && handoff === null && (
              <div className="gp-selection-bar" role="region" aria-label={copy.selected}>
                <span>
                  <span aria-hidden="true">☑ </span>
                  {copy.selected} {draft.selected.length}
                </span>
                <button type="button" className="gp-btn gp-btn-quiet" onClick={() => setDraft((now) => ({ ...now, selected: [] }))}>
                  {copy.clearSelection}
                </button>
                <button ref={handoffRef} type="button" className="gp-btn gp-btn-primary" onClick={() => beginHandoff(draft.selected)}>
                  <span aria-hidden="true">✦ </span>
                  {copy.handoffSelected(draft.selected.length)}
                </button>
              </div>
            )}
            {handoff !== null && (
              <HandoffPreview
                quotes={quotes}
                draft={handoff}
                onDraft={(next) => setDraft((now) => ({ ...now, handoff: now.handoff ? { ...now.handoff, ...next } : null }))}
                onRemove={(id) => setDraft((now) => ({ ...now, handoff: now.handoff ? { ...now.handoff, ids: now.handoff.ids.filter((one) => one !== id) } : null }))}
                onCancel={cancelHandoff}
                onStart={start}
                sending={startStatus?.kind === 'sending'}
                error={startStatus?.kind === 'failed' ? startStatus.error : null}
              />
            )}
            {sentence !== null && (
              <p className="gp-say gp-say-error gp-room-say" role="status">
                {sentence}
              </p>
            )}
            {!canStart && !props.closed && room.state === 'open' && <p className="gp-say gp-quiet gp-room-say">{copy.noPermission}</p>}
            <WorkComposer
              ref={box}
              text={draft.text}
              replyTo={draft.replyTo !== null ? (byId.get(draft.replyTo) ?? null) : null}
              sending={recordStatus?.kind === 'sending'}
              disabled={props.closed}
              placeholder={props.closed && props.stopped !== null ? chatErrorSentence(props.stopped, room.owner) : undefined}
              onText={(text) => setDraft((now) => ({ ...now, text }))}
              onCancelReply={() => setDraft((now) => ({ ...now, replyTo: null }))}
              onRecord={record}
            />
          </div>
          {panel !== null && (
            <>
              <button type="button" className="gp-scrim" aria-label={copy.close} tabIndex={-1} onClick={closePanel} />
              <ContextPanel open={panel} tasks={tasks} onClose={closePanel} onBack={(to) => setPanel({ kind: to })} />
            </>
          )}
        </div>
      </section>
    </WorkScopeContext.Provider>
  )
}

