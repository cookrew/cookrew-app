import type { RoomRow } from '../../../shared/room-chat'
import { RoomMembers } from './CardRoomTools'
import './room-chat.css'

/**
 * THE ROOM ON A SANDBOX'S CARD AT THE DEVICES STOP (Room UX v5): its members as
 * initial avatars, and what this account can do with it.
 *
 *   an owned room        the avatars (the owner alone too) and SHARE: the sheet
 *   a member's room      the avatars and OPEN: the member's view of its agent
 *   a sandbox, no room   SHARE: the sheet says how a room opens
 *   anything else        nothing
 *
 * An ended room keeps its avatars and offers nothing to press.
 */

export interface MachineRoomRowProps {
  readonly room: RoomRow | null
  /** The machine is a sandbox device (its card says whose). */
  readonly sandbox: boolean
  readonly onShare: () => void
  readonly onOpen: () => void
}

/** A machine's room in the rows read, by device id (ids compare in any case). */
export function roomOfMachine(rooms: readonly RoomRow[], machineId: string): RoomRow | null {
  const id = machineId.toLowerCase()
  return rooms.find((one) => one.deviceId.toLowerCase() === id) ?? null
}

export function MachineRoomRow({ room, sandbox, onShare, onOpen }: MachineRoomRowProps): React.JSX.Element | null {
  if (room === null && !sandbox) return null
  const open = room === null || room.state === 'open'
  const owner = room === null || room.role === 'owner'
  return (
    // A press here is the row's: the machine's frame under it opens the machine on any other press.
    <span className="cr-room-row" data-room-role={room?.role ?? 'none'} onClick={(e) => e.stopPropagation()}>
      {room !== null && <RoomMembers room={{ owner: room.owner, members: room.members, present: [] }} />}
      {open && owner && (
        <button type="button" className="cr-look-toggle cr-look-corner" title={room === null ? 'Share this sandbox' : 'Share this room'} onClick={onShare}>
          SHARE
        </button>
      )}
      {open && !owner && (
        <button type="button" className="cr-look-toggle cr-look-corner" title={`Open @${room.owner}’s room`} onClick={onOpen}>
          OPEN
        </button>
      )}
    </span>
  )
}
