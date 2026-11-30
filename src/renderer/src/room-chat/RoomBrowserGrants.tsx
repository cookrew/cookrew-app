import { useEffect, useState } from 'react'
import { chatErrorSentence, ROOM_CHAT_COPY, type ChatError } from '../../../shared/room-chat'
import type { MemberCard } from '../../../shared/room-cards'
import type { CookrewApi } from '../api'

/**
 * WHO MAY USE EACH BROWSER (owner 2026-12-01), in the room's sheet on the
 * owner's own device: every browser card the room's members can see, as a
 * tile, with one press per member to let them operate it and one more to stop
 * (main/room/room-cards.ts · grant decides; this only asks). The member sees
 * the same on the card itself ("You can use this browser" / "View only").
 */

export type GrantsApi = Pick<CookrewApi, 'chatCards' | 'chatCardGrant'>
type BrowserCard = Extract<MemberCard, { kind: 'browser' }>

export function RoomBrowserGrants(props: { api: GrantsApi; deviceId: string; members: readonly string[]; initial?: readonly BrowserCard[] }): React.JSX.Element {
  const { api, deviceId, members, initial } = props
  const [browsers, setBrowsers] = useState<readonly BrowserCard[] | null>(initial ?? null)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<ChatError | null>(null)

  useEffect(() => {
    if (initial !== undefined || api.chatCards === undefined) return undefined
    let live = true
    void api
      .chatCards(deviceId)
      .then((answer) => {
        if (!live) return
        if (answer.ok) setBrowsers(answer.value.cards.filter((card): card is BrowserCard => card.kind === 'browser'))
        else setSaid(answer.error)
      })
      .catch(() => live && setSaid('offline'))
    return () => {
      live = false
    }
  }, [api, deviceId, initial])

  const toggle = (card: BrowserCard, username: string, on: boolean): void => {
    if (busy !== null || api.chatCardGrant === undefined) return
    setBusy(`${card.id} ${username}`)
    setSaid(null)
    void api
      .chatCardGrant(deviceId, card.id, username, on)
      .then((answer) => {
        if (!answer.ok) return setSaid(answer.error)
        setBrowsers((held) => held?.map((one) => (one.id === card.id ? { ...one, grantees: answer.value.grantees } : one)) ?? held)
      })
      .catch(() => setSaid('offline'))
      .finally(() => setBusy(null))
  }

  return (
    <section className="cr-room-grants" aria-label={ROOM_CHAT_COPY.grantsTitle}>
      <div className="cr-ws-say quiet">{ROOM_CHAT_COPY.grantsTitle}</div>
      {browsers === null && said === null && <p className="cr-ws-say quiet">Reading…</p>}
      {browsers !== null && browsers.length === 0 && <p className="cr-ws-say quiet">{ROOM_CHAT_COPY.grantsNone}</p>}
      {browsers?.map((card) => (
        <div key={card.id} className="cr-room-grant" data-card-id={card.id}>
          <b>{card.name}</b>
          <small>{card.title || card.url}</small>
          <span className="cr-room-grant-who">
            {members.map((username) => {
              const on = (card.grantees ?? []).includes(username)
              return (
                <button
                  key={username}
                  type="button"
                  className={`cr-ws-cancel${on ? ' on' : ''}`}
                  aria-pressed={on}
                  title={on ? `@${username} can use ${card.name}. Press to stop.` : `Let @${username} use ${card.name}.`}
                  disabled={busy !== null}
                  onClick={() => toggle(card, username, !on)}>
                  @{username} {on ? '· can use' : '· view only'}
                </button>
              )
            })}
          </span>
        </div>
      ))}
      {said !== null && (
        <p className="cr-ws-say refused" role="status">
          {chatErrorSentence(said, '')}
        </p>
      )}
    </section>
  )
}
