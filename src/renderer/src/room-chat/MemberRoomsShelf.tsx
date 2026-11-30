import type { RoomRow } from '../../../shared/room-chat'
import { MachineRoomRow } from './MachineRoomRow'
import './room-chat.css'

/**
 * SHARED WITH YOU, ON THE DEVICES STOP (Room UX v5 §3): the open rooms of other
 * accounts' sandboxes this account is a member of, each with its members and
 * OPEN, the member's view of its agent (MemberRoomView.tsx). This account's own
 * rooms are on its sandboxes' cards (use-devices-rooms.tsx).
 */
export function MemberRoomsShelf({ rooms, showing, onOpen }: { rooms: readonly RoomRow[]; showing: boolean; onOpen: (room: RoomRow) => void }): React.JSX.Element | null {
  const theirs = rooms.filter((one) => one.role === 'member' && one.state === 'open')
  if (!showing || theirs.length === 0) return null
  return (
    <nav className="cr-room-shelf" aria-label="Shared with you">
      <span>Shared with you</span>
      {theirs.map((one) => (
        <span key={one.deviceId} className="cr-room-shelf-room" title={`${one.workspace} · @${one.owner}’s sandbox`}>
          <b>{one.workspace}</b>
          <small>@{one.owner}</small>
          <MachineRoomRow room={one} sandbox onShare={() => undefined} onOpen={() => onOpen(one)} />
        </span>
      ))}
    </nav>
  )
}
