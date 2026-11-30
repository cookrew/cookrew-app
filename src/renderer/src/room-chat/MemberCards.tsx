import { useCallback, useEffect, useState } from 'react'
import { chatErrorSentence, memberMaySee, type ChatAnswer, type ChatError } from '../../../shared/room-chat'
import { thumbSrc, MEMBER_TYPE_MAX, MEMBER_URL_MAX, type MemberCard, type MemberCards, type MemberNote, type MemberThumb } from '../../../shared/room-cards'
import type { CookrewApi } from '../api'

/**
 * A MEMBER'S CARDS ON ANOTHER ACCOUNT'S SANDBOX (Room UX v5 §3), beside the
 * room agent's CHAT (MemberRoomView.tsx): each browser card in a frame of its
 * own — its address, its picture to press, a line to type — and each note,
 * read and written whole. What is drawn is what memberMaySee allows; the agent
 * is the CHAT beside these, and a terminal is never drawn at all.
 */

export type MemberCardsApi = Pick<CookrewApi, 'chatCards' | 'chatCardThumb' | 'chatCardBrowse' | 'chatCardNote' | 'chatCardNoteWrite'>

/** How often the list of cards is read again while the view is open. */
const CARDS_EVERY_MS = 10_000
/** How often an open browser's picture is asked for. */
const THUMB_EVERY_MS = 1_500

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
      {shown.length === 0 && <p className="cr-ws-say quiet">No browser or note on this sandbox yet.</p>}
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

export function MemberBrowserCard({ api, deviceId, owner, card, closed }: { api: MemberCardsApi; deviceId: string; owner: string; card: BrowserCard; closed: boolean }): React.JSX.Element {
  const [thumb, setThumb] = useState<MemberThumb | null>(null)
  const [address, setAddress] = useState(card.url)
  const [typed, setTyped] = useState('')
  const [said, setSaid] = useState<ChatError | null>(null)
  const [busy, setBusy] = useState(false)

  const look = useCallback((): void => {
    void (api.chatCardThumb?.(deviceId, card.id) ?? Promise.resolve(offline<MemberThumb | null>()))
      .catch(() => offline<MemberThumb | null>())
      .then((answer) => {
        if (answer.ok && answer.value !== null) setThumb((held) => (held?.version === answer.value?.version && held?.data === answer.value?.data ? held : answer.value))
      })
  }, [api, deviceId, card.id])

  useEffect(() => {
    look()
    const timer = setInterval(look, THUMB_EVERY_MS)
    return () => clearInterval(timer)
  }, [look])

  const act = (verb: 'navigate' | 'click' | 'type', input: unknown, after?: () => void): void => {
    if (closed || busy) return
    setBusy(true)
    setSaid(null)
    void (api.chatCardBrowse?.(deviceId, card.id, verb, input) ?? Promise.resolve(offline<true>()))
      .catch(() => offline<true>())
      .then((answer) => {
        if (!answer.ok) setSaid(answer.error)
        else after?.()
        look()
      })
      .finally(() => setBusy(false))
  }

  const press = (event: React.MouseEvent<HTMLImageElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return
    const fx = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
    const fy = Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))
    act('click', { fx, fy })
  }

  return (
    <section className="cr-member-card cr-member-browser" data-card-kind="browser" aria-label={`${card.name}, browser`}>
      <header className="cr-member-card-head">
        <b>{card.name}</b>
        <small>browser{card.title ? ` · ${card.title}` : ''}</small>
      </header>
      <form
        className="cr-member-row"
        onSubmit={(e) => {
          e.preventDefault()
          act('navigate', address)
        }}>
        <input className="cr-ws-input" type="text" value={address} maxLength={MEMBER_URL_MAX} aria-label={`${card.name} address`} disabled={closed} onChange={(e) => setAddress(e.target.value)} />
        <button type="submit" className="cr-ws-cancel" disabled={closed || busy || address.trim() === ''}>
          GO
        </button>
      </form>
      <div className="cr-member-frame">
        {thumb ? (
          <img src={thumbSrc(thumb)} alt={`${card.name}: ${card.title || card.url}`} draggable={false} onClick={press} title="Press to click here" />
        ) : (
          <p className="cr-ws-say quiet">Opening the page…</p>
        )}
      </div>
      <form
        className="cr-member-row"
        onSubmit={(e) => {
          e.preventDefault()
          act('type', { text: typed, enter: true }, () => setTyped(''))
        }}>
        <input
          className="cr-ws-input"
          type="text"
          value={typed}
          maxLength={MEMBER_TYPE_MAX}
          placeholder="Type into the page (press a field first)…"
          aria-label={`Type into ${card.name}`}
          disabled={closed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <button type="submit" className="cr-ws-cancel" disabled={closed || busy}>
          TYPE ⏎
        </button>
      </form>
      {said !== null && (
        <p className="cr-room-view-say" role="status">
          {chatErrorSentence(said, owner)}
        </p>
      )}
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
