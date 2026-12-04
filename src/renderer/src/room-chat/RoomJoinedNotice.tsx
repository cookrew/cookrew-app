import { useCallback, useState } from 'react'
import type { ChatRoomNow } from '../../../shared/room-chat'
import { JOINED_SEEN_KEY, joinedKeyOf, joinedNotice, joinedSeen, markJoinedSeen } from '../../../shared/room-welcome'
import './room-chat.css'

/**
 * WHO JOINED, IN THE OWNER'S CHAT (shared/room-welcome.ts · joinedNotice): on a
 * shared card, one line over the CHAT — "@pseudoyu joined the Room" — for
 * whoever is on the Room's list that this page has not told its owner of. ×
 * puts it away for those names; a later member brings it back for theirs.
 */

const readStore = (): string | null => {
  try {
    return window.localStorage.getItem(JOINED_SEEN_KEY)
  } catch {
    return null
  }
}

const writeStore = (raw: string): void => {
  try {
    window.localStorage.setItem(JOINED_SEEN_KEY, raw)
  } catch {
    // A page that keeps nothing says the line again next time: no harm.
  }
}

/** The names told of for this card, kept in this page's storage. */
export function useJoinedSeen(room: ChatRoomNow | null): { seen: readonly string[]; onSeen: (names: readonly string[]) => void } {
  const key = room === null ? null : joinedKeyOf(room)
  const [told, setTold] = useState<{ key: string | null; names: readonly string[] }>(() => ({ key, names: key === null ? [] : joinedSeen(readStore(), key) }))
  // Another card in the same overlay: read its own list.
  const seen = told.key === key ? told.names : key === null ? [] : joinedSeen(readStore(), key)
  const onSeen = useCallback(
    (names: readonly string[]) => {
      if (key === null) return
      const raw = markJoinedSeen(readStore(), key, names)
      writeStore(raw)
      setTold({ key, names: joinedSeen(raw, key) })
    },
    [key]
  )
  return { seen, onSeen }
}

export function RoomJoinedNotice({ room, seen, onSeen }: { room: ChatRoomNow | null; seen: readonly string[]; onSeen: (names: readonly string[]) => void }): React.JSX.Element | null {
  if (room === null || room.role !== 'owner') return null
  const notice = joinedNotice(room.members, room.owner, seen)
  if (notice === null) return null
  return (
    <div className="cr-room-joined" role="status">
      <span>{notice.text}</span>
      <button type="button" className="cr-room-joined-x" aria-label="Dismiss" title="Dismiss" onClick={() => onSeen(notice.names)}>
        ×
      </button>
    </div>
  )
}

/** The line with its own memory: what TerminalOverlay draws over a shared card's CHAT. */
export function CardJoinedNotice({ room }: { room: ChatRoomNow | null }): React.JSX.Element | null {
  const { seen, onSeen } = useJoinedSeen(room)
  return <RoomJoinedNotice room={room} seen={seen} onSeen={onSeen} />
}
