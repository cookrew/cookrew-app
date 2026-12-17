import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  chatErrorSentence,
  composerRoute,
  memberMaySee,
  roomTimeline,
  ROOM_CHAT_COPY,
  timelineEntries,
  type ChatAnswer,
  type ChatError,
  type ChatRoomNow,
  type MemberRoomRow
} from '../../../shared/room-chat'
import { ROOM_TEXT_MAX, type RoomMessage } from '../../../shared/room'
import type { MemberCard, MemberNote } from '../../../shared/room-cards'
import { welcomeSteps, whoIsHere, type WelcomeStep } from '../../../shared/room-welcome'
import { cookrew, type CookrewApi } from '../api'
import { MemberCardsColumn, useMemberCards, type MemberCardsApi } from './MemberCards'
import { useMemberRoom, roomChatStore } from './card-room'
import { RoomMembers } from './CardRoomTools'
import { RoomLines } from './RoomLines'
import { RoomShareSheet, type ShareSheetApi } from './RoomShareSheet'
import type { RoomChatApi, RoomChatStore } from './room-chat-store'
import { memberRoomPlace, useMemberRoomOpen } from './member-room-place'
import { RoomWelcome } from './RoomWelcome'
import { focusMemberCard } from './room-welcome-actions'
import { useRoomWelcome } from './use-room-welcome'
import { roomWorkOn } from './work/room-work-model'
import { RoomWorkView } from './work/RoomWorkView'
import type { WorkActionApi } from './work/use-work-actions'
// The CHAT on paper (its phosphor tokens as the zoomed terminal's), loaded with this view: TerminalOverlay,
// which brings it otherwise, is lazy, and a member who opened no agent first saw the CRT.
import '../transcript-paper.css'
import './room-chat.css'

/**
 * A MEMBER'S VIEW OF ANOTHER ACCOUNT'S SANDBOX (Room UX v5 §3): opened from the
 * devices stop, the sandbox's canvas as a member may use it, under a banner
 * that says so. The room's agent is its CHAT: the room as the member can read
 * it (the sandbox's api/room: the members' lines and the agent's answers; the
 * owner's own turns are not sent to members), and a box that says a line. Only
 * the owner asks the agent: a member's `@agent` is refused by the sandbox and
 * said so here (agent_owner_only). Beside it, each browser card (its picture;
 * on one its maker let this member use, an address, the picture to press and a
 * line to type) and each note (read and written).
 * No LIVE, no terminal, no Share, no files: absent, not disabled (memberMaySee).
 *
 * THE SAME VIEW ON THE CONSOLE (owner 2026-12-05): there, `api` is the page's
 * own (console/console-room-api.ts, the same room clients main runs) and
 * `store` holds the room it reads; on the desktop both default to the window's.
 */

export type MemberSendApi = Pick<CookrewApi, 'chatPost' | 'chatSend'>

/** Everything a member's view asks: its room, its box, its cards, its members sheet, and the room's work. */
export type MemberRoomApi = MemberSendApi & MemberCardsApi & RoomChatApi & ShareSheetApi & WorkActionApi

export interface MemberRoomSource {
  /** Where the room is asked; the window's own (cookrew()) when left out. */
  readonly api?: MemberRoomApi
  /** Where the room is held while it shows; the window's own when left out. */
  readonly store?: RoomChatStore
}

/** Send what a member typed where it goes (shared/room-chat.ts · composerRoute). */
export async function sendAsMember(api: MemberSendApi, deviceId: string, text: string): Promise<ChatAnswer<RoomMessage>> {
  const route = composerRoute('member', text)
  const sent = route === 'ask' ? api.chatSend?.(deviceId, text) : api.chatPost?.(deviceId, text)
  if (sent === undefined) return { ok: false, error: 'failed' }
  return sent.catch((): ChatAnswer<RoomMessage> => ({ ok: false, error: 'offline' }))
}

/**
 * The members a member's head shows: the room's while they are in it, or it ended; none once they were taken
 * off it, when the registry gives this account no list at all (the last one read named them among the rest).
 */
export const memberHeadOf = (room: ChatRoomNow | null, stopped: ChatError | null): ChatRoomNow | null => (stopped === 'removed' ? null : room)

export function MemberRoomView({ api, store }: MemberRoomSource = {}): React.JSX.Element | null {
  const open = useMemberRoomOpen()
  if (open === null || !memberMaySee('agent')) return null
  return <MemberRoom key={open.deviceId} row={open} api={api ?? cookrew()} store={store ?? roomChatStore} />
}

/**
 * THE MEMBER'S CANVAS, as drawn: the banner, the agent's CHAT, and the
 * browser and note cards beside it. Whatever `cards` holds, only what
 * memberMaySee allows is drawn (MemberCards.tsx · sideCards); the agent column
 * is there while the room has an agent card, or before the list is read.
 */
export function MemberCanvas(props: {
  owner: string
  deviceId: string
  cards: readonly MemberCard[] | null
  closed: boolean
  /** The owner turned room collaboration on: members may `@agent`, and are told what that means. */
  collab?: boolean
  chat: ReactNode
  api: MemberCardsApi
  /** A card was made here: read the list again. */
  onChanged?: () => void
  /** A member's first visit (RoomWelcome.tsx): drawn in the banner's place while it shows. */
  welcome?: ReactNode
}): React.JSX.Element {
  const agent = props.cards?.find((card) => card.kind === 'agent') ?? null
  const showAgent = memberMaySee('agent') && (props.cards === null || agent !== null)
  return (
    <>
      {props.welcome ?? (
        <p className="cr-room-view-lede cr-member-banner" role="note">
          {props.collab === true ? ROOM_CHAT_COPY.memberLedeCollab(props.owner) : ROOM_CHAT_COPY.memberLede(props.owner)}
        </p>
      )}
      <div className="cr-member-canvas">
        {showAgent && (
          <section className="cr-member-agent" data-card-kind="agent" aria-label={`${agent?.name ?? 'agent'}, agent`}>
            {props.chat}
          </section>
        )}
        <MemberCardsColumn api={props.api} deviceId={props.deviceId} owner={props.owner} cards={props.cards ?? []} closed={props.closed} onChanged={props.onChanged} />
      </div>
    </>
  )
}

function MemberRoom({ row, api, store }: { row: MemberRoomRow; api: MemberRoomApi; store: RoomChatStore }): React.JSX.Element {
  const { key, state } = useMemberRoom(row.deviceId, store)
  const { cards, error: cardsError, reread } = useMemberCards(api, row.deviceId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<ChatError | null>(null)
  const [sheet, setSheet] = useState(false)
  const room = state.kind === 'ready' ? state.room : null
  const messages = state.kind === 'ready' ? state.messages : []
  const owner = room?.owner ?? row.owner
  // The member reads no transcript: every line of the room is shown as said, the agent's answers included.
  const entries = useMemo(() => timelineEntries([], roomTimeline([], messages, { owner, transcript: false })), [messages, owner])
  const roomStopped: ChatError | null = state.kind === 'failed' ? state.error : state.kind === 'ready' ? (state.error ?? (row.state === 'ended' ? 'room_ended' : null)) : null
  // Taken off the list shows on whichever line hears it first: the cards' poll, or the room's stream.
  const stopped: ChatError | null = roomStopped ?? (cardsError === 'removed' ? 'removed' : null)
  const closed = stopped === 'room_ended' || stopped === 'removed' || stopped === 'no_room'
  const head = memberHeadOf(room, stopped)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !sheet) memberRoomPlace.close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheet])

  const send = (): void => {
    const words = text.trim()
    if (words === '' || busy || closed) return
    setBusy(true)
    setSaid(null)
    void sendAsMember(api, row.deviceId, words)
      .then((answer) => {
        if (!answer.ok) return setSaid(answer.error)
        setText('')
        store.heard(key, answer.value)
      })
      .finally(() => setBusy(false))
  }

  // THE WELCOME (shared/room-welcome.ts): each step goes where it says, in this view.
  const view = useRef<HTMLElement>(null)
  const box = useRef<HTMLInputElement>(null)
  const welcome = useRoomWelcome(row.roomId)
  const [wants, setWants] = useState<'box' | 'note' | null>(null)
  useEffect(() => {
    if (wants === 'box' && box.current !== null) {
      box.current.focus()
      box.current.setSelectionRange(box.current.value.length, box.current.value.length)
      setWants(null)
    } else if (wants === 'note' && view.current !== null && focusMemberCard(view.current, 'note')) setWants(null)
  }, [wants, text, cards])
  const press = (step: WelcomeStep): (() => void) => () => {
    if (step.kind === 'chat') {
      if (step.prefill !== undefined && text.trim() === '') setText(step.prefill)
      setWants('box')
    } else if (step.kind === 'browser' && view.current !== null) focusMemberCard(view.current, 'browser')
    else if (step.kind === 'notes' && view.current !== null && !focusMemberCard(view.current, 'note')) {
      // No note yet: the step makes one, as NEW NOTE does, and goes to it once the list has it.
      setSaid(null)
      void (api.chatCardNewNote?.(row.deviceId, '') ?? Promise.resolve<ChatAnswer<MemberNote>>({ ok: false, error: 'offline' }))
        .catch((): ChatAnswer<MemberNote> => ({ ok: false, error: 'offline' }))
        .then((answer) => {
          if (!answer.ok) return setSaid(answer.error)
          setWants('note')
          reread()
        })
    }
  }
  const welcoming = welcome.shown && !closed && state.kind !== 'failed'

  const sentence = said ?? stopped
  // THE SHARED ROOM (gulpill): a sandbox that names its working agents, and a page that can act on them,
  // show the room's work in the agent's column; an older sandbox or page keeps the lines and the box below.
  const work = roomWorkOn(room, api) ? room : null
  return (
    <section ref={view} className="cr-room-view" aria-label={`${row.workspace}, @${row.owner}'s sandbox`}>
      <header className="zv-fv-head">
        <button type="button" className="cr-look-toggle cr-look-corner" title="Back to devices" aria-label="Back to devices" onClick={() => memberRoomPlace.close()}>
          ‹
        </button>
        <span className="zv-fv-who">
          <b>{room?.agentName ?? 'agent'}</b>
          <small>
            <span>{row.workspace}</span>
            <span>Room · @{owner}’s sandbox</span>
          </small>
        </span>
        <span className="zv-fv-tools">
          {head && <RoomMembers room={head} />}
          {/* Members, and Leave: a member's sheet changes nothing else (RoomShareSheet.tsx). */}
          <button type="button" className="cr-look-toggle cr-look-corner" title="Members" onClick={() => setSheet(true)}>
            ⋯
          </button>
        </span>
      </header>
      <MemberCanvas
        owner={owner}
        deviceId={row.deviceId}
        cards={cards?.cards ?? null}
        closed={closed}
        collab={room?.collab === true}
        api={api}
        onChanged={reread}
        welcome={
          welcoming ? (
            <RoomWelcome
              owner={owner}
              workspace={row.workspace}
              here={whoIsHere(room?.members ?? row.members, owner, null, room?.present ?? [])}
              steps={welcomeSteps({ owner, collab: room?.collab === true, cards: cards?.cards ?? [] }).map((step) => ({ ...step, onPress: press(step) }))}
              onDismiss={welcome.dismiss}
            />
          ) : undefined
        }
        chat={
          work !== null ? (
            <>
              {said !== null && (
                <p className="cr-room-view-say" role="status">
                  {chatErrorSentence(said, owner)}
                </p>
              )}
              <RoomWorkView
                room={work}
                messages={messages}
                api={api}
                deviceId={row.deviceId}
                roomKey={key}
                me={room?.me ?? null}
                heard={(message) => store.heard(key, message)}
                stopped={stopped}
                closed={closed}
              />
            </>
          ) : (
            <>
              <div className="lod-overlay cr-room-view-chat">
                <div className="popout-main look-chat look-records">
                  <div className="ctx-transcript">
                    <div className="ctx-block">
                      {state.kind === 'loading' && <p className="cr-ws-say quiet">Reading the room…</p>}
                      <RoomLines lines={entries.flatMap((one) => (one.kind === 'line' ? [one.message] : []))} />
                    </div>
                  </div>
                </div>
              </div>
              {sentence !== null && (
                <p className="cr-room-view-say" role="status">
                  {chatErrorSentence(sentence, owner)}
                </p>
              )}
              <form
                className="cr-room-view-box"
                onSubmit={(e) => {
                  e.preventDefault()
                  send()
                }}>
                <input
                  ref={box}
                  className="cr-ws-input"
                  type="text"
                  value={text}
                  maxLength={ROOM_TEXT_MAX}
                  placeholder={closed && sentence !== null ? chatErrorSentence(sentence, owner) : room?.collab === true ? ROOM_CHAT_COPY.hint : ROOM_CHAT_COPY.memberHint}
                  aria-label="Message the room"
                  disabled={closed}
                  onChange={(e) => setText(e.target.value)}
                />
                <button type="submit" className="cr-ws-cancel" disabled={closed || busy || text.trim() === ''}>
                  SEND
                </button>
              </form>
            </>
          )
        }
      />
      {sheet && <RoomShareSheet api={api} deviceId={row.deviceId} onClose={() => setSheet(false)} onLeft={() => memberRoomPlace.close()} />}
    </section>
  )
}
