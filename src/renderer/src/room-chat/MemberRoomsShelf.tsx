import { useEffect, useState } from 'react'
import type { MemberRoomRow } from '../../../shared/room-chat'
import type { CookrewApi } from '../api'
import { memberRoomPlace } from './member-room-place'
import './room-chat.css'

/**
 * SHARED WITH YOU, ON THE DEVICES STOP (Room UX v5 §3): the sandboxes of other
 * accounts this account is a member of, each opened as the member's view of
 * its agent (MemberRoomView.tsx). Only in the desktop's window, which holds the
 * account (main/room/room-chat.ts · memberRooms); read while the stop shows.
 */

/** How often the list is read again while the stop shows. */
export const SHELF_EVERY_MS = 60_000

export function MemberRoomsShelf({ api, showing }: { api: Pick<CookrewApi, 'chatRooms'>; showing: boolean }): React.JSX.Element | null {
  const [rooms, setRooms] = useState<readonly MemberRoomRow[]>([])
  useEffect(() => {
    if (!showing || !api.chatRooms) return undefined
    let live = true
    const read = (): void => {
      api.chatRooms?.().then(
        (answer) => live && answer.ok && setRooms(answer.value.filter((one) => one.state === 'open')),
        () => undefined
      )
    }
    read()
    const timer = setInterval(read, SHELF_EVERY_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [api, showing])
  if (!showing || rooms.length === 0) return null
  return (
    <nav className="cr-room-shelf" aria-label="Shared with you">
      <span>Shared with you</span>
      {rooms.map((one) => (
        <button key={one.deviceId} type="button" className="cr-ws-cancel" title={`${one.workspace} · @${one.owner}’s sandbox`} onClick={() => memberRoomPlace.open(one)}>
          <b>{one.workspace}</b>
          <small>@{one.owner}</small>
        </button>
      ))}
    </nav>
  )
}
