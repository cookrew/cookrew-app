import { useCallback, useEffect, useState } from 'react'
import { chatErrorSentence, memberMaySee, ROOM_CHAT_COPY, type ChatAnswer, type ChatError } from '../../../shared/room-chat'
import { thumbSrc, type MemberCard, type MemberCards, type MemberNote, type MemberThumb } from '../../../shared/room-cards'
import type { CookrewApi } from '../api'

/**
 * A MEMBER'S CARDS ON ANOTHER ACCOUNT'S SANDBOX (Room UX v5 §3), beside the
 * room agent's CHAT (MemberRoomView.tsx): each note, read and written whole,
 * and the picture of any browser card the owner opened to members. What is
 * drawn is what the sandbox listed and memberMaySee allows; the agent is the
 * CHAT beside these, and a terminal is never drawn at all.
 */

export type MemberCardsApi = Pick<CookrewApi, 'chatCards' | 'chatCardThumb' | 'chatCardNote' | 'chatCardNoteWrite'>

/** How often the list of cards is read again while the view is open. */
const CARDS_EVERY_MS = 10_000
/** How often an opened browser's picture is asked for (the sandbox allows 20 a minute per card). */
const THUMB_EVERY_MS = 4_000

const offline = <T,>(): ChatAnswer<T> => ({ ok: false, error: 'offline' })

/** The room's cards, read now and every few seconds; null until the first answer. */
export function useMemberCards(api: MemberCardsApi, deviceId: string): { cards: MemberCards | null; error: ChatError | null } {
  const [cards, setCards] = useState<MemberCards | null>(null)
  const [error, setError] = useState<ChatError | null>(null)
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
  }, [api, deviceId])
  return { cards, error }
}

/** The cards a member's view draws beside the CHAT: browsers and notes, as memberMaySee allows. */
export const sideCards = (cards: readonly MemberCard[]): MemberCard[] =>
  cards.filter((card) => memberMaySee(card.kind) && card.kind !== 'agent')

export function MemberCardsColumn(props: { api: MemberCardsApi; deviceId: string; owner: string; cards: readonly MemberCard[]; closed: boolean }): React.JSX.Element {
  const shown = sideCards(props.cards)
  return (
    <aside className="cr-member-cards" aria-label="Shared cards">
      {shown.length === 0 && <p className="cr-ws-say quiet">No note here yet.</p>}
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

/**
 * AN OPENED BROWSER CARD, AS A PICTURE (the security review of c007389c): no
 * address bar, no press, no typing — a member drives no browser, because the
 * sandbox's browser has no network boundary to hold a guest to. The picture is
 * asked for every few seconds while the room is open, and not at all once it
 * is closed (ended, or this member removed).
 */
export function MemberBrowserCard({ api, deviceId, card, closed }: { api: MemberCardsApi; deviceId: string; owner: string; card: BrowserCard; closed: boolean }): React.JSX.Element {
  const [thumb, setThumb] = useState<MemberThumb | null>(null)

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

  return (
    <section className="cr-member-card cr-member-browser" data-card-kind="browser" aria-label={`${card.name}, browser`}>
      <header className="cr-member-card-head">
        <b>{card.name}</b>
        <small>browser · {card.title || card.url}</small>
      </header>
      <div className="cr-member-frame">
        {thumb && !closed ? (
          <img src={thumbSrc(thumb)} alt={`${card.name}: ${card.title || card.url}`} draggable={false} />
        ) : (
          <p className="cr-ws-say quiet">{closed ? 'No live picture: this room is closed.' : 'Waiting for a picture…'}</p>
        )}
      </div>
      <p className="cr-ws-say quiet">{ROOM_CHAT_COPY.browserViewOnly}</p>
    </section>
  )
}

export function MemberNoteCard({ api, deviceId, owner, card, closed }: { api: MemberCardsApi; deviceId: string; owner: string; card: NoteCard; closed: boolean }): React.JSX.Element {
  const [held, setHeld] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [said, setSaid] = useState<ChatError | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void (api.chatCardNote?.(deviceId, card.id) ?? Promise.resolve(offline<MemberNote>()))
      .catch(() => offline<MemberNote>())
      .then((answer) => {
        if (!live) return
        if (!answer.ok) return setSaid(answer.error)
        setHeld(answer.value.content)
        setDraft(answer.value.content)
      })
    return () => {
      live = false
    }
  }, [api, deviceId, card.id])

  const save = (): void => {
    if (closed || busy || held === null || draft === held) return
    setBusy(true)
    setSaid(null)
    void (api.chatCardNoteWrite?.(deviceId, card.id, draft) ?? Promise.resolve(offline<MemberNote>()))
      .catch(() => offline<MemberNote>())
      .then((answer) => {
        if (!answer.ok) return setSaid(answer.error)
        setHeld(answer.value.content)
        setDraft(answer.value.content)
      })
      .finally(() => setBusy(false))
  }

  const changed = held !== null && draft !== held
  return (
    <section className="cr-member-card cr-member-note" data-card-kind="note" aria-label={`${card.name}, note`}>
      <header className="cr-member-card-head">
        <b>{card.name}</b>
        <small>note · {card.lines} {card.lines === 1 ? 'line' : 'lines'}</small>
      </header>
      <textarea className="cr-member-note-text" value={held === null ? '' : draft} placeholder={held === null ? 'Reading the note…' : ''} aria-label={`${card.name} text`} disabled={closed || held === null} onChange={(e) => setDraft(e.target.value)} />
      <div className="cr-member-row">
        <small className="cr-member-note-state">{held === null ? '' : changed ? 'Not saved' : 'Saved'}</small>
        <button type="button" className="cr-ws-cancel" disabled={closed || busy || !changed} onClick={save}>
          SAVE
        </button>
      </div>
      {said !== null && (
        <p className="cr-room-view-say" role="status">
          {chatErrorSentence(said, owner)}
        </p>
      )}
    </section>
  )
}
