import { useCallback, useEffect, useState } from 'react'
import { InviteLinkRow } from '../room-invite/InviteLinkRow'
import { typedMembers } from '../../../shared/rooms'
import { chatErrorSentence, NO_ROOM_YET, ROOM_CHAT_COPY, type ChatRoomNow } from '../../../shared/room-chat'
import type { CookrewApi } from '../api'
import { useSheetEscape } from '../workspace-sheet'
import { RoomAvatar } from './RoomLines'
import { RoomBrowserGrants } from './RoomBrowserGrants'
import { RoomCollabPanel } from './RoomCollabPanel'
import '../sandbox-share/sandbox-share.css'
import './room-chat.css'

/**
 * SHARE THIS ROOM (Room UX v5 §2, docs/room-ux/panel-share.html), built on the
 * Share-into-sandbox sheet's skeleton (sandbox-share/SandboxShareSheet.tsx):
 * the wall's sheet language, a field, a list, a foot.
 *
 *   owner   People (usernames, INVITE), what members can and cannot do, the
 *           members with REMOVE, the invite link's row (its own lane wires it),
 *           and who may use each browser (RoomBrowserGrants.tsx)
 *   member  the same members, nothing to change, and Leave
 *
 * Every change is the whole member list, as the registry takes it (PUT members).
 */

export type ShareSheetApi = Pick<CookrewApi, 'chatRoom' | 'chatShare' | 'chatLeave' | 'roomInvitesNew' | 'roomInvitesRevoke' | 'chatCollab' | 'chatCards' | 'chatCardGrant'>

export interface RoomShareSheetProps {
  readonly api: ShareSheetApi
  /** The sandbox device the room lives on. */
  readonly deviceId: string
  readonly onClose: () => void
  /** A member left: the view of the room closes with the sheet. */
  readonly onLeft?: () => void
  /** The room as already read (a caller holding it, or a test): drawn at once, then read again. */
  readonly initial?: ChatRoomNow
  /** An owner's act on the sandbox itself, before Close (the console's Remove); the desktop passes none. */
  readonly foot?: React.ReactNode
}

type Read = { readonly kind: 'loading' } | { readonly kind: 'failed'; readonly why: string } | { readonly kind: 'ready'; readonly room: ChatRoomNow }

export function RoomShareSheet({ api, deviceId, onClose, onLeft, initial, foot }: RoomShareSheetProps): React.JSX.Element {
  const [read, setRead] = useState<Read>(initial ? { kind: 'ready', room: initial } : { kind: 'loading' })
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null)
  useSheetEscape(onClose)

  const load = useCallback((): void => {
    // Past every message: the sheet needs the room, not its words (15 digits, as the machine call line takes them).
    const asked = api.chatRoom?.(deviceId, 999_999_999_999_999)
    if (!asked) return setRead({ kind: 'failed', why: ROOM_CHAT_COPY.failed })
    asked.then(
      (answer) =>
        setRead(
          answer.ok
            ? { kind: 'ready', room: answer.value.room }
            : // A sandbox with no room yet: the sheet says how one opens.
              { kind: 'failed', why: answer.error === 'no_room' ? NO_ROOM_YET : chatErrorSentence(answer.error, '') }
        ),
      () => setRead({ kind: 'failed', why: ROOM_CHAT_COPY.offline })
    )
  }, [api, deviceId])
  useEffect(load, [load])

  const room = read.kind === 'ready' ? read.room : null
  const owner = room?.role === 'owner'
  const members = room ? room.members.filter((one) => one.username !== room.owner).map((one) => one.username) : []

  const [link, setLink] = useState<{ url: string; expiresAt: number; token: string } | null>(null)
  const [linkBusy, setLinkBusy] = useState(false)

  // A link's token lives in the URL's fragment, and is kept only here while the sheet is open.
  const tokenOf = (url: string): string => {
    const at = url.indexOf('#')
    return at === -1 ? '' : url.slice(at + 1)
  }
  const newLink = useCallback((): void => {
    if (linkBusy || !api.roomInvitesNew || room === null || room.roomId === null) return
    setLinkBusy(true)
    const minted = api.roomInvitesNew(room.roomId)
    // A NEW LINK retires the one on screen first; a revoke that fails changes nothing the person can see.
    const replaced = link !== null && api.roomInvitesRevoke !== undefined ? api.roomInvitesRevoke(room.roomId, link.token).catch(() => null) : null
    Promise.resolve(replaced)
      .then(() => minted)
      .then(
        (answer) => {
          if (answer.ok) setLink({ url: answer.value.url, expiresAt: answer.value.expiresAt, token: tokenOf(answer.value.url) })
          else setSaid({ text: 'The link could not be made. Try again.', bad: true })
        },
        () => setSaid({ text: 'The link could not be made. Try again.', bad: true })
      )
      .finally(() => setLinkBusy(false))
  }, [api, link, linkBusy, room])
  const revokeLink = useCallback((): void => {
    if (linkBusy || link === null || room === null || room.roomId === null || !api.roomInvitesRevoke) return
    setLinkBusy(true)
    api.roomInvitesRevoke(room.roomId, link.token).then(
      () => setLink(null),
      () => setSaid({ text: 'The link could not be revoked. Try again.', bad: true })
    ).finally(() => setLinkBusy(false))
  }, [api, link, linkBusy, room])


  const put = (next: readonly string[], done: string): void => {
    if (busy || !api.chatShare) return
    setBusy(true)
    setSaid(null)
    api
      .chatShare(deviceId, next)
      .then(
        (answer) => {
          if (!answer.ok) return setSaid({ text: chatErrorSentence(answer.error, room?.owner ?? ''), bad: true })
          setTyped('')
          setSaid({ text: done, bad: false })
          load()
        },
        () => setSaid({ text: ROOM_CHAT_COPY.offline, bad: true })
      )
      .finally(() => setBusy(false))
  }

  const invite = (): void => {
    const names = typedMembers(typed).filter((one) => one !== room?.owner && !members.includes(one))
    if (names.length === 0) return
    put([...members, ...names], `Invited ${names.map((one) => `@${one}`).join(' ')}.`)
  }

  const leave = (): void => {
    if (busy || !api.chatLeave) return
    setBusy(true)
    api
      .chatLeave(deviceId)
      .then(
        (answer) => {
          if (!answer.ok) return setSaid({ text: chatErrorSentence(answer.error, room?.owner ?? ''), bad: true })
          onLeft?.()
          onClose()
        },
        () => setSaid({ text: ROOM_CHAT_COPY.offline, bad: true })
      )
      .finally(() => setBusy(false))
  }

  return (
    <div className="cr-wsw-sheet cr-room-layer" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cr-ws-new cr-room-sheet" role="dialog" aria-label={owner ? 'Share this room' : 'In this room'}>
        <div className="cr-ws-new-head">{(owner ? 'Share this room' : 'In this room').toUpperCase()}</div>
        {room && <p className="cr-ws-say quiet">{room.workspace}</p>}
        {read.kind === 'loading' && <p className="cr-ws-say quiet">Reading the room…</p>}
        {read.kind === 'failed' && <p className="cr-ws-say refused">{read.why}</p>}
        {room && owner && (
          <>
            <label className="cr-ws-say quiet" htmlFor="cr-room-people">
              People
            </label>
            <div className="cr-room-sheet-row">
              <input
                id="cr-room-people"
                className="cr-ws-input"
                type="text"
                value={typed}
                placeholder="@mira @carol"
                aria-label="People"
                disabled={room.state === 'ended'}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && invite()}
              />
              <button type="button" className="cr-ws-cancel" disabled={busy || typed.trim() === '' || room.state === 'ended'} onClick={invite}>
                INVITE
              </button>
            </div>
            <InviteLinkRow
              url={link?.url ?? null}
              expiresAt={link?.expiresAt ?? null}
              busy={linkBusy}
              onCreate={newLink}
              onRevoke={revokeLink}
            />
          </>
        )}
        {room && (
          <>
            <div className="cr-ws-say quiet">In this room</div>
            <ul className="cr-room-sheet-list">
              <li data-member={room.owner}>
                <RoomAvatar username={room.owner} owner present={room.present.includes(room.owner)} />
                <b>@{room.owner}</b>
                <small>owner</small>
              </li>
              {members.map((one) => (
                <li key={one} data-member={one}>
                  <RoomAvatar username={one} present={room.present.includes(one)} />
                  <b>@{one}</b>
                  {owner && room.state !== 'ended' && (
                    <button type="button" className="cr-ws-cancel" disabled={busy} onClick={() => put(members.filter((m) => m !== one), `@${one} can no longer reach this room.`)}>
                      REMOVE
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {owner && (
              <p className="cr-ws-say quiet">
                {room.collab ? ROOM_CHAT_COPY.collabOn : `${ROOM_CHAT_COPY.canDo} ${ROOM_CHAT_COPY.cannotDo}`}
              </p>
            )}
            {/* The owner's switch for room collaboration: the owner's own device only (a member's sheet never draws it). */}
            {owner && room.state !== 'ended' && <RoomCollabPanel api={api} deviceId={deviceId} />}
            {/* Who may use each browser: one press per member, on the owner's own device only. */}
            {owner && room.state !== 'ended' && members.length > 0 && <RoomBrowserGrants api={api} deviceId={deviceId} members={members} />}
            {room.state === 'ended' && <p className="cr-ws-say refused">{ROOM_CHAT_COPY.ended}</p>}
          </>
        )}
        {said && (
          <p className={`cr-ws-say${said.bad ? ' refused' : ''}`} role="status">
            {said.text}
          </p>
        )}
        <div className="cr-ws-new-foot">
          {room && !owner && (
            <button type="button" className="cr-ws-cancel" disabled={busy} onClick={leave}>
              Leave
            </button>
          )}
          {foot}
          <button type="button" className="cr-ws-cancel" autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
