import { useCallback, useEffect, useRef, useState } from 'react'
import { ROOM_TEXT_MAX, type RoomMessage } from '../../../shared/room'
import type { RoomHere, RoomView as RoomViewData } from '../../../shared/rooms'
import { MembersPanel } from './MembersPanel'
import { RoomAvatar, RoomAvatars } from './RoomAvatars'
import { diffFiles, type DiffFile } from './room-here'
import { mergeMessages, type RoomTransport } from './room-transport'
import './room.css'
import './rooms.css'

/**
 * A ROOM (redesign 2026-11-30, §4), the same view on the desktop and on the
 * console, for its owner and its members: the workspace, its sandbox and
 * whose it is, who is in it (a dot on whoever is here) and who the agent is
 * working for; the chat with each line's author (the agent drawn as itself);
 * a box to say one (`@agent` asks the agent); the Changes, file by file; and
 * the Members panel.
 *
 * EVERYTHING IS TEXT. Messages, names and the diff are React text nodes in
 * pre-wrapped blocks: no markdown, no HTML, no link is made or followed.
 */

export const ROOM_VIEW_COPY = {
  hint: 'Message the room…  @agent asks the agent',
  send: 'SEND',
  sending: 'Sending…',
  close: 'Close',
  members: 'Members',
  changesTab: 'Changes',
  changes: 'Changes',
  noChanges: 'Nothing has changed in the workspace yet.',
  empty: 'Nobody has said anything yet.',
  loading: 'Opening the room…',
  diffLoading: 'Reading the changes…',
  truncated: 'The changes are longer than 1 MB; the rest is not shown.',
  refresh: 'Read again',
  working: (username: string): string => `agent is working for @${username}`,
  ended: 'This sandbox has ended. The room keeps its last page, and nothing more can be said.',
  where: (sandbox: string, account: string): string => `${sandbox} · @${account}`
} as const

/** Pages read on opening, oldest first: the first 5,000 messages at most, then everything new as it is said. */
const OPEN_PAGES = 25
/** How often who is here and who the agent works for are asked again. */
export const HERE_EVERY_MS = 10_000

export function RoomMessageRow({ message }: { message: RoomMessage }): React.JSX.Element {
  const agent = message.author.role === 'agent'
  return (
    <li className="cr-room-message cr-rooms-message" data-role={agent ? 'agent' : 'person'} data-id={message.id}>
      <RoomAvatar username={message.author.username} agent={agent} />
      <b className="cr-rooms-who">{message.author.username}</b>
      <time dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      <p className="cr-room-text">{message.text}</p>
    </li>
  )
}

function FileRow({ file }: { file: DiffFile }): React.JSX.Element {
  return (
    <details className="cr-rooms-file">
      <summary>
        <span className="cr-rooms-path">{file.path}</span>
        <span className="cr-rooms-count">
          {file.added > 0 && <span className="cr-rooms-add">+{file.added}</span>}
          {file.removed > 0 && <span className="cr-rooms-del">{` −${file.removed}`}</span>}
        </span>
      </summary>
      <pre className="cr-room-diff-text">{file.lines.join('\n')}</pre>
    </details>
  )
}

export function ChangesList({ files, truncated }: { files: readonly DiffFile[]; truncated: boolean }): React.JSX.Element {
  return (
    <>
      {files.length === 0 && <small className="cr-rooms-quiet">{ROOM_VIEW_COPY.noChanges}</small>}
      {files.map((file) => (
        <FileRow key={file.path} file={file} />
      ))}
      {truncated && <small className="cr-rooms-quiet">{ROOM_VIEW_COPY.truncated}</small>}
    </>
  )
}

function ChangesPanel({ transport, said }: { transport: RoomTransport; said: number }): React.JSX.Element {
  const [diff, setDiff] = useState<{ files: DiffFile[]; truncated: boolean } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const read = useCallback((): void => {
    setProblem(null)
    void transport.diff().then((answer) => (answer.ok ? setDiff({ files: diffFiles(answer.value.text), truncated: answer.value.truncated }) : setProblem(answer.why)))
  }, [transport])
  // Read again whenever the room says something: the agent's changes come with its replies.
  useEffect(read, [read, said])
  return (
    <section className="cr-rooms-changes" aria-label={ROOM_VIEW_COPY.changes}>
      <span className="cr-rooms-row">
        <b>{ROOM_VIEW_COPY.changes}</b>
        <button type="button" className="cr-rooms-btn" onClick={read}>
          {ROOM_VIEW_COPY.refresh}
        </button>
      </span>
      {problem && <small className="cr-rooms-problem">{problem}</small>}
      {diff === null && !problem && <small className="cr-rooms-quiet">{ROOM_VIEW_COPY.diffLoading}</small>}
      {diff && <ChangesList files={diff.files} truncated={diff.truncated} />}
    </section>
  )
}

export function RoomHead({ room, sandbox, here, members = false, onMembers, onClose }: { room: RoomViewData; sandbox: string; here: RoomHere | null; members?: boolean; onMembers: () => void; onClose: () => void }): React.JSX.Element {
  return (
    <header className="cr-rooms-head">
      <b>{room.workspace}</b>
      <small>{ROOM_VIEW_COPY.where(sandbox, room.account)}</small>
      <span className="cr-rooms-acts">
        <RoomAvatars members={room.members} owner={room.owner} present={here?.present ?? []} />
        <button type="button" className="cr-rooms-btn" aria-pressed={members} onClick={onMembers}>
          {ROOM_VIEW_COPY.members}
        </button>
        <button type="button" className="cr-rooms-btn" onClick={onClose}>
          {ROOM_VIEW_COPY.close}
        </button>
      </span>
      {here?.workingFor && (
        <small className="cr-rooms-working" role="status">
          {ROOM_VIEW_COPY.working(here.workingFor)}
        </small>
      )}
    </header>
  )
}

export interface RoomActions {
  readonly busy: boolean
  readonly problem: string | null
  readonly onTransfer: (username: string) => void
  readonly onRemove: (username: string) => void
  readonly onLeave: () => void
}

export interface RoomViewProps {
  room: RoomViewData
  me: string
  /** The sandbox's name, as its card says it. */
  sandbox: string
  transport: RoomTransport
  actions: RoomActions
  onClose: () => void
  /** The side panel it opens on; Members for a room opened to manage them. */
  initialSide?: 'changes' | 'members'
}

export function RoomView({ room, me, sandbox, transport, actions, onClose, initialSide = 'changes' }: RoomViewProps): React.JSX.Element {
  const [here, setHere] = useState<RoomHere | null>(null)
  const [messages, setMessages] = useState<readonly RoomMessage[]>([])
  const [side, setSide] = useState<'changes' | 'members'>(initialSide)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [gone, setGone] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const list = useRef<HTMLOListElement | null>(null)
  const ended = room.state === 'ended' || here?.state === 'ended'

  useEffect(() => {
    let stop: (() => void) | null = null
    let cancelled = false
    void (async () => {
      const about = await transport.info()
      if (cancelled) return
      if (!about.ok) {
        setOpened(true)
        return about.gone ? setGone(about.why) : setProblem(about.why)
      }
      setHere(about.value.here)
      let held: readonly RoomMessage[] = []
      for (let page = 0; page < OPEN_PAGES; page += 1) {
        const read = await transport.messages(held.length > 0 ? held[held.length - 1].id : 0)
        if (cancelled || !read.ok || read.value.length === 0) break
        held = mergeMessages(held, read.value)
      }
      if (cancelled) return
      setMessages(held)
      setOpened(true)
      stop = transport.watch(
        held.length > 0 ? held[held.length - 1].id : 0,
        (more) => setMessages((now) => mergeMessages(now, more)),
        (why) => setGone(why)
      )
    })()
    return () => {
      cancelled = true
      stop?.()
    }
  }, [transport])

  // Who is here and who the agent works for change without a word said: asked again while open.
  useEffect(() => {
    const timer = setInterval(() => {
      void transport.info().then((about) => {
        if (about.ok) setHere(about.value.here)
      })
    }, HERE_EVERY_MS)
    return () => clearInterval(timer)
  }, [transport])

  useEffect(() => {
    const at = list.current
    if (at) at.scrollTop = at.scrollHeight
  }, [messages.length])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (text === '' || sending || ended) return
    setSending(true)
    setProblem(null)
    const answer = await transport.send(text)
    setSending(false)
    if (!answer.ok) {
      if (answer.gone) setGone(answer.why)
      else setProblem(answer.why)
      return
    }
    setDraft('')
    if (answer.value) setMessages((now) => mergeMessages(now, [answer.value as RoomMessage]))
  }
  const closed = gone !== null || ended

  return (
    <div className="cr-room-veil" role="dialog" aria-modal="true" aria-label={room.workspace}>
      <section className="cr-rooms-room">
        <RoomHead room={room} sandbox={sandbox} here={here} members={side === 'members'} onMembers={() => setSide((was) => (was === 'members' ? 'changes' : 'members'))} onClose={onClose} />
        {gone && (
          <p className="cr-rooms-problem" role="alert">
            {gone}
          </p>
        )}
        {ended && <p className="cr-rooms-quiet">{ROOM_VIEW_COPY.ended}</p>}
        <div className="cr-rooms-body">
          <div className="cr-rooms-chat">
            <ol className="cr-room-list" ref={list}>
              {!opened && <li className="cr-room-empty">{ROOM_VIEW_COPY.loading}</li>}
              {opened && messages.length === 0 && !gone && <li className="cr-room-empty">{ROOM_VIEW_COPY.empty}</li>}
              {messages.map((message) => (
                <RoomMessageRow key={message.id} message={message} />
              ))}
            </ol>
            <form
              className="cr-room-say"
              onSubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              <textarea
                value={draft}
                maxLength={ROOM_TEXT_MAX}
                placeholder={ROOM_VIEW_COPY.hint}
                aria-label={ROOM_VIEW_COPY.hint}
                disabled={closed}
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              <button type="submit" className="cr-rooms-btn solid" disabled={sending || closed || draft.trim() === ''}>
                {sending ? ROOM_VIEW_COPY.sending : ROOM_VIEW_COPY.send}
              </button>
            </form>
            {problem && (
              <small className="cr-rooms-problem" role="alert">
                {problem}
              </small>
            )}
          </div>
          <aside className="cr-rooms-side" data-panel={side}>
            {side === 'changes' && !gone && <ChangesPanel transport={transport} said={messages.length} />}
            {side === 'members' && (
              <MembersPanel
                room={room}
                me={me}
                present={here?.present ?? []}
                busy={actions.busy}
                problem={actions.problem}
                onTransfer={actions.onTransfer}
                onRemove={actions.onRemove}
                onLeave={actions.onLeave}
              />
            )}
            <button type="button" className="cr-rooms-btn cr-rooms-side-switch" onClick={() => setSide((was) => (was === 'members' ? 'changes' : 'members'))}>
              {side === 'members' ? ROOM_VIEW_COPY.changesTab : ROOM_VIEW_COPY.members}
            </button>
          </aside>
        </div>
      </section>
    </div>
  )
}

export default RoomView
