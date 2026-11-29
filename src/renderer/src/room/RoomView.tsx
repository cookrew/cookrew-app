import { useCallback, useEffect, useRef, useState } from 'react'
import { ROOM_TEXT_MAX, type RoomInfo, type RoomMessage } from '../../../shared/room'
import { initialsOf, mergeMessages, type RoomTransport } from './room-transport'
import './room.css'

/**
 * A SANDBOX'S ROOM (S6), the same view for its owner and for a guest: the
 * chat with who said each line, a box to say one (`@agent` asks the agent),
 * and the workspace's diff. Inside a room the members are shown (owner
 * ruling: rooms show presence; nowhere else on the canvas does).
 *
 * EVERYTHING IS TEXT. Messages and the diff are drawn as React text nodes in
 * pre-wrapped blocks: no markdown, no HTML, no link is made or followed.
 */

export const ROOM_VIEW_COPY = {
  chat: 'Chat',
  diff: 'Diff',
  hint: '@agent to ask the agent',
  send: 'Send',
  sending: 'Sending…',
  close: 'Close',
  notice: 'Everything said here is visible to the room’s members: its owner, its guests and its agent.',
  empty: 'Nobody has said anything yet.',
  loading: 'Opening the room…',
  diffLoading: 'Reading the diff…',
  truncated: 'The diff is longer than 1 MB; the rest is not shown.',
  refresh: 'Read again'
} as const

/** Pages read on opening, oldest first: the first 5,000 messages at most, then everything new as it is said. */
const OPEN_PAGES = 25

function Chip({ username, role }: { username: string; role: string }): React.JSX.Element {
  return (
    <span className="cr-room-chip" data-role={role} title={`@${username}`}>
      <span className="cr-room-initials" aria-hidden="true">
        {initialsOf(username)}
      </span>
      <span className="cr-room-name">@{username}</span>
    </span>
  )
}

export function RoomMessageRow({ message }: { message: RoomMessage }): React.JSX.Element {
  return (
    <li className="cr-room-message" data-role={message.author.role} data-id={message.id}>
      <Chip username={message.author.username} role={message.author.role} />
      <time dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      <p className="cr-room-text">{message.text}</p>
    </li>
  )
}

function DiffTab({ transport }: { transport: RoomTransport }): React.JSX.Element {
  const [diff, setDiff] = useState<{ text: string; truncated: boolean } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const read = useCallback((): void => {
    setProblem(null)
    void transport.diff().then((answer) => (answer.ok ? setDiff(answer.value) : setProblem(answer.why)))
  }, [transport])
  useEffect(read, [read])
  return (
    <div className="cr-room-diff">
      <button type="button" className="cr-routing-btn" onClick={read}>
        {ROOM_VIEW_COPY.refresh}
      </button>
      {problem && <small className="cr-routing-bad">{problem}</small>}
      {diff === null && !problem && <small>{ROOM_VIEW_COPY.diffLoading}</small>}
      {diff?.truncated && <small>{ROOM_VIEW_COPY.truncated}</small>}
      {diff && <pre className="cr-room-diff-text">{diff.text}</pre>}
    </div>
  )
}

export function RoomView({ title, transport, onClose }: { title: string; transport: RoomTransport; onClose: () => void }): React.JSX.Element {
  const [info, setInfo] = useState<RoomInfo | null>(null)
  const [messages, setMessages] = useState<readonly RoomMessage[]>([])
  const [tab, setTab] = useState<'chat' | 'diff'>('chat')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [gone, setGone] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const list = useRef<HTMLOListElement | null>(null)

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
      setInfo(about.value)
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

  useEffect(() => {
    const at = list.current
    if (at) at.scrollTop = at.scrollHeight
  }, [messages.length])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (text === '' || sending) return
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

  return (
    <div className="cr-room-veil" role="dialog" aria-modal="true" aria-label={title}>
      <section className="cr-room">
        <header className="cr-room-head">
          <b>{info?.name ?? title}</b>
          {info && <small>{`${info.agent.name} · ${info.agent.status}`}</small>}
          <button type="button" className="cr-routing-btn" onClick={onClose}>
            {ROOM_VIEW_COPY.close}
          </button>
        </header>
        {info && (
          <div className="cr-room-members" aria-label="Members">
            {info.members.map((member) => (
              <Chip key={member.username} username={member.username} role={member.role} />
            ))}
          </div>
        )}
        <p className="cr-room-notice">{ROOM_VIEW_COPY.notice}</p>
        <div className="cr-room-tabs" role="tablist">
          {(['chat', 'diff'] as const).map((one) => (
            <button key={one} type="button" role="tab" aria-selected={tab === one} className="cr-routing-btn" onClick={() => setTab(one)}>
              {ROOM_VIEW_COPY[one]}
            </button>
          ))}
        </div>
        {gone && (
          <p className="cr-routing-bad" role="alert">
            {gone}
          </p>
        )}
        {tab === 'diff' && !gone && <DiffTab transport={transport} />}
        {tab === 'chat' && (
          <>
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
                disabled={gone !== null}
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              <button type="submit" className="cr-routing-btn primary" disabled={sending || gone !== null || draft.trim() === ''}>
                {sending ? ROOM_VIEW_COPY.sending : ROOM_VIEW_COPY.send}
              </button>
            </form>
            {problem && (
              <small className="cr-routing-bad" role="alert">
                {problem}
              </small>
            )}
          </>
        )}
      </section>
    </div>
  )
}
