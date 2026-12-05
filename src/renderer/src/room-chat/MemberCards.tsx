import { useCallback, useEffect, useState, type MouseEvent } from 'react'
import { chatErrorSentence, memberMaySee, ROOM_CHAT_COPY, type ChatAnswer, type ChatError } from '../../../shared/room-chat'
import { thumbSrc, type MemberBrowse, type MemberCard, type MemberCards, type MemberNote, type MemberThumb } from '../../../shared/room-cards'
import type { CookrewApi } from '../api'

/**
 * A MEMBER'S CARDS ON ANOTHER ACCOUNT'S SANDBOX (Room UX v5 §3; owner
 * 2026-12-01), beside the room agent's CHAT (MemberRoomView.tsx): every note
 * of the room, read and written here, and every browser, its picture to watch —
 * and, on one its maker let this member use, an address, a picture to press
 * and a line to type. What is drawn is what the sandbox listed and memberMaySee
 * allows; the agent is the CHAT beside these, and a terminal is never drawn.
 */

export type MemberCardsApi = Pick<CookrewApi, 'chatCards' | 'chatCardThumb' | 'chatCardNote' | 'chatCardWriteNote' | 'chatCardNewNote' | 'chatCardBrowse'>

/** How often the list of cards is read again while the view is open. */
const CARDS_EVERY_MS = 10_000
/** How often a browser's picture is asked for (the sandbox allows 20 a minute per card). */
const THUMB_EVERY_MS = 4_000
/** A press shows on the picture this soon after. */
const THUMB_AFTER_ACTION_MS = 600

const offline = <T,>(): ChatAnswer<T> => ({ ok: false, error: 'offline' })

/** The room's cards, read now and every few seconds; null until the first answer. `reread` reads them again now. */
export function useMemberCards(api: MemberCardsApi, deviceId: string): { cards: MemberCards | null; error: ChatError | null; reread: () => void } {
  const [cards, setCards] = useState<MemberCards | null>(null)
  const [error, setError] = useState<ChatError | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    const read = (): void => {
      void (api.chatCards?.(deviceId) ?? Promise.resolve(offline<MemberCards>()))
        .catch(() => offline<MemberCards>())
        .then((answer) => {
          if (!live) return
          if (answer.ok) {
            setCards(answer.value)
            setError(null)
          } else setError(answer.error)
        })
    }
    read()
    const timer = setInterval(read, CARDS_EVERY_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [api, deviceId, tick])
  const reread = useCallback(() => setTick((n) => n + 1), [])
  return { cards, error, reread }
}

/** The cards a member's view draws beside the CHAT: browsers and notes, as memberMaySee allows. */
export const sideCards = (cards: readonly MemberCard[]): MemberCard[] =>
  cards.filter((card) => memberMaySee(card.kind) && card.kind !== 'agent')

interface ColumnProps {
  api: MemberCardsApi
  deviceId: string
  owner: string
  cards: readonly MemberCard[]
  closed: boolean
  /** A card was made: read the list again. */
  onChanged?: () => void
}

export function MemberCardsColumn(props: ColumnProps): React.JSX.Element {
  const shown = sideCards(props.cards)
  const [said, setSaid] = useState<ChatError | null>(null)
  const newNote = (): void => {
    setSaid(null)
    void (props.api.chatCardNewNote?.(props.deviceId, '') ?? Promise.resolve(offline<MemberNote>()))
      .catch(() => offline<MemberNote>())
      .then((answer) => (answer.ok ? props.onChanged?.() : setSaid(answer.error)))
  }
  return (
    <aside className="cr-member-cards" aria-label="Shared cards">
      {!props.closed && (
        <div className="cr-member-row">
          <button type="button" className="cr-ws-cancel" onClick={newNote}>
            NEW NOTE
          </button>
          {said !== null && <small role="status">{chatErrorSentence(said, props.owner)}</small>}
        </div>
      )}
      {shown.length === 0 && <p className="cr-ws-say quiet">Nothing else is on this room’s canvas yet.</p>}
      {shown.map((card) =>
        card.kind === 'browser' ? (
          <MemberBrowserCard key={card.id} {...props} card={card} />
        ) : card.kind === 'note' ? (
          <MemberNoteCard key={card.id} {...props} card={card} />
        ) : null
      )}
    </aside>
  )
}

type BrowserCard = Extract<MemberCard, { kind: 'browser' }>
type NoteCard = Extract<MemberCard, { kind: 'note' }>

/** Where on the picture a press landed, 0..1 of its width and height. */
const pressAt = (event: MouseEvent<HTMLImageElement>): { x: number; y: number } | null => {
  const box = event.currentTarget.getBoundingClientRect()
  if (box.width <= 0 || box.height <= 0) return null
  const clamp = (value: number): number => Math.min(1, Math.max(0, value))
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }
}

/**
 * A BROWSER CARD: its picture, asked for every few seconds while the room is
 * open and not at all once it is closed. On a card this member may operate
 * (its maker's own, or granted: `operable`), an address, a picture to press and
 * a line to type; on any other, a line that says who can let them.
 */
export function MemberBrowserCard({ api, deviceId, owner, card, closed }: ColumnProps & { card: BrowserCard }): React.JSX.Element {
  const [thumb, setThumb] = useState<MemberThumb | null>(null)
  const [address, setAddress] = useState(card.url)
  const [typed, setTyped] = useState('')
  const [said, setSaid] = useState<ChatError | null>(null)
  const usable = card.operable && !closed

  const look = useCallback((): void => {
    void (api.chatCardThumb?.(deviceId, card.id) ?? Promise.resolve(offline<MemberThumb | null>()))
      .catch(() => offline<MemberThumb | null>())
      .then((answer) => {
        if (answer.ok && answer.value !== null) setThumb((held) => (held?.version === answer.value?.version && held?.data === answer.value?.data ? held : answer.value))
      })
  }, [api, deviceId, card.id])

  useEffect(() => {
    if (closed) return undefined
    look()
    const timer = setInterval(look, THUMB_EVERY_MS)
    return () => clearInterval(timer)
  }, [look, closed])

  const act = (action: MemberBrowse, after?: () => void): void => {
    setSaid(null)
    void (api.chatCardBrowse?.(deviceId, card.id, action) ?? Promise.resolve(offline<true>()))
      .catch(() => offline<true>())
      .then((answer) => {
        if (!answer.ok) return setSaid(answer.error)
        after?.()
        setTimeout(look, THUMB_AFTER_ACTION_MS)
      })
  }

  return (
    <section className="cr-member-card cr-member-browser" tabIndex={-1} data-card-kind="browser" data-card-id={card.id} aria-label={`${card.name}, browser`}>
      <header className="cr-member-card-head">
        <b>{card.name}</b>
        <small>browser · {card.title || card.url}</small>
      </header>
      {usable && (
        <form className="cr-member-row" onSubmit={(e) => (e.preventDefault(), act({ kind: 'navigate', url: address.trim() }))}>
          <input className="cr-ws-input" type="url" value={address} aria-label={`${card.name} address`} onChange={(e) => setAddress(e.target.value)} />
          <button type="submit" className="cr-ws-cancel" disabled={address.trim() === ''}>
            GO
          </button>
        </form>
      )}
      <div className="cr-member-frame">
        {thumb && !closed ? (
          <img
            src={thumbSrc(thumb)}
            alt={`${card.name}: ${card.title || card.url}`}
            draggable={false}
            onClick={(event) => {
              const at = usable ? pressAt(event) : null
              if (at !== null) act({ kind: 'click', ...at })
            }}
          />
        ) : (
          <p className="cr-ws-say quiet">{closed ? 'No live picture: this room is closed.' : 'Waiting for a picture…'}</p>
        )}
      </div>
      {usable && (
        <form className="cr-member-row" onSubmit={(e) => (e.preventDefault(), typed !== '' && act({ kind: 'type', text: typed }, () => setTyped('')))}>
          <input className="cr-ws-input" type="text" value={typed} aria-label={`Type into ${card.name}`} placeholder="Type into the page…" onChange={(e) => setTyped(e.target.value)} />
          <button type="submit" className="cr-ws-cancel" disabled={typed === ''}>
            TYPE
          </button>
          <button type="button" className="cr-ws-cancel" title="Enter" onClick={() => act({ kind: 'key', key: 'Enter' })}>
            ↵
          </button>
          <button type="button" className="cr-ws-cancel" title="Backspace" onClick={() => act({ kind: 'key', key: 'Backspace' })}>
            ⌫
          </button>
        </form>
      )}
      {/* Closed (ended, or this member taken off it): nothing here is anyone's to use, so nothing says who may. */}
      {!closed && <p className="cr-ws-say quiet">{card.operable ? ROOM_CHAT_COPY.browserYours : ROOM_CHAT_COPY.browserViewOnly(card.creator || owner)}</p>}
      {said !== null && (
        <p className="cr-room-view-say" role="status">
          {chatErrorSentence(said, owner)}
        </p>
      )}
    </section>
  )
}

/**
 * A NOTE OF THE ROOM: read, and written while the room is open (its words
 * replaced whole on SAVE; the sandbox records who wrote them). Read only once
 * the room is closed. A locked or secrets note is never listed at all.
 */
export function MemberNoteCard({ api, deviceId, owner, card, closed }: ColumnProps & { card: NoteCard }): React.JSX.Element {
  const [content, setContent] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [author, setAuthor] = useState<string | null>(card.author)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<ChatError | null>(null)

  useEffect(() => {
    let live = true
    void (api.chatCardNote?.(deviceId, card.id) ?? Promise.resolve(offline<MemberNote>()))
      .catch(() => offline<MemberNote>())
      .then((answer) => {
        if (!live) return
        if (!answer.ok) return setSaid(answer.error)
        setContent(answer.value.content)
        setDraft(answer.value.content)
      })
    return () => {
      live = false
    }
  }, [api, deviceId, card.id])

  const save = (): void => {
    if (busy || content === null) return
    setBusy(true)
    setSaid(null)
    void (api.chatCardWriteNote?.(deviceId, card.id, draft) ?? Promise.resolve(offline<MemberNote>()))
      .catch(() => offline<MemberNote>())
      .then((answer) => {
        if (!answer.ok) return setSaid(answer.error)
        setContent(answer.value.content)
        setDraft(answer.value.content)
        setAuthor(answer.value.author)
      })
      .finally(() => setBusy(false))
  }

  const about = `note · ${card.lines} ${card.lines === 1 ? 'line' : 'lines'}${author ? ` · by @${author}` : ''}${closed ? ' · read only' : ''}`
  return (
    <section className="cr-member-card cr-member-note" tabIndex={-1} data-card-kind="note" data-card-id={card.id} aria-label={`${card.name}, note`}>
      <header className="cr-member-card-head">
        <b>{card.name}</b>
        <small>{about}</small>
      </header>
      {closed ? (
        <pre className="cr-member-note-text">{content ?? 'Reading the note…'}</pre>
      ) : (
        <form className="cr-member-note-edit" onSubmit={(e) => (e.preventDefault(), save())}>
          <textarea
            className="cr-member-note-text"
            value={draft}
            aria-label={`${card.name}, words`}
            placeholder={content === null ? 'Reading the note…' : 'Write here…'}
            disabled={content === null}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="cr-ws-cancel" disabled={busy || content === null || draft === content}>
            SAVE
          </button>
        </form>
      )}
      {said !== null && (
        <p className="cr-room-view-say" role="status">
          {chatErrorSentence(said, owner)}
        </p>
      )}
    </section>
  )
}
