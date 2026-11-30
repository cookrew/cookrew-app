import { useEffect, useMemo, useState } from 'react'
import {
  chatErrorSentence,
  composerRoute,
  memberMaySee,
  roomTimeline,
  ROOM_CHAT_COPY,
  timelineEntries,
  type ChatAnswer,
  type ChatError,
  type MemberRoomRow
} from '../../../shared/room-chat'
import { ROOM_TEXT_MAX, type RoomMessage } from '../../../shared/room'
import { cookrew, type CookrewApi } from '../api'
import { useMemberRoom, roomChatStore } from './card-room'
import { RoomMembers } from './CardRoomTools'
import { RoomLines } from './RoomLines'
import { RoomShareSheet } from './RoomShareSheet'
import { memberRoomPlace, useMemberRoomOpen } from './member-room-place'
import './room-chat.css'

/**
 * A MEMBER'S VIEW OF ANOTHER ACCOUNT'S SANDBOX (Room UX v5 §3): opened from the
 * devices stop, the room's agent card and nothing a member may not use. Its
 * CHAT is the room as the member can read it (the sandbox's api/room: the
 * members' lines and the agent's answers), its box says a line or, with
 * `@agent`, asks the agent. No LIVE, no terminal, no Share: absent, not
 * disabled (memberMaySee). The browser and notes come with the next lane.
 */

export type MemberSendApi = Pick<CookrewApi, 'chatPost' | 'chatSend'>

/** Send what a member typed where it goes (shared/room-chat.ts · composerRoute). */
export async function sendAsMember(api: MemberSendApi, deviceId: string, text: string): Promise<ChatAnswer<RoomMessage>> {
  const route = composerRoute('member', text)
  const sent = route === 'ask' ? api.chatSend?.(deviceId, text) : api.chatPost?.(deviceId, text)
  if (sent === undefined) return { ok: false, error: 'failed' }
  return sent.catch((): ChatAnswer<RoomMessage> => ({ ok: false, error: 'offline' }))
}

export function MemberRoomView(): React.JSX.Element | null {
  const open = useMemberRoomOpen()
  if (open === null || !memberMaySee('agent')) return null
  return <MemberRoom key={open.deviceId} row={open} />
}

function MemberRoom({ row }: { row: MemberRoomRow }): React.JSX.Element {
  const { key, state } = useMemberRoom(row.deviceId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<ChatError | null>(null)
  const [sheet, setSheet] = useState(false)
  const room = state.kind === 'ready' ? state.room : null
  const messages = state.kind === 'ready' ? state.messages : []
  const owner = room?.owner ?? row.owner
  // The member reads no transcript: every line of the room is shown as said, the agent's answers included.
  const entries = useMemo(() => timelineEntries([], roomTimeline([], messages, { owner, transcript: false })), [messages, owner])
  const stopped: ChatError | null = state.kind === 'failed' ? state.error : state.kind === 'ready' ? (state.error ?? (row.state === 'ended' ? 'room_ended' : null)) : null
  const closed = stopped === 'room_ended' || stopped === 'removed' || stopped === 'no_room'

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
    void sendAsMember(cookrew(), row.deviceId, words)
      .then((answer) => {
        if (!answer.ok) return setSaid(answer.error)
        setText('')
        roomChatStore.heard(key, answer.value)
      })
      .finally(() => setBusy(false))
  }

  const sentence = said ?? stopped
  return (
    <section className="cr-room-view" aria-label={`${row.workspace}, @${row.owner}'s sandbox`}>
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
          {room && <RoomMembers room={room} />}
          {/* Members, and Leave: a member's sheet changes nothing else (RoomShareSheet.tsx). */}
          <button type="button" className="cr-look-toggle cr-look-corner" title="Members" onClick={() => setSheet(true)}>
            ⋯
          </button>
        </span>
      </header>
      <p className="cr-room-view-lede">{ROOM_CHAT_COPY.memberLede(owner)}</p>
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
          className="cr-ws-input"
          type="text"
          value={text}
          maxLength={ROOM_TEXT_MAX}
          placeholder={closed && sentence !== null ? chatErrorSentence(sentence, owner) : ROOM_CHAT_COPY.hint}
          aria-label="Message the room"
          disabled={closed}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="cr-ws-cancel" disabled={closed || busy || text.trim() === ''}>
          SEND
        </button>
      </form>
      {sheet && <RoomShareSheet api={cookrew()} deviceId={row.deviceId} onClose={() => setSheet(false)} onLeft={() => memberRoomPlace.close()} />}
    </section>
  )
}
