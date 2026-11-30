import type { RoomView } from '../../../shared/rooms'
import { RoomAvatars } from './RoomAvatars'
import { ageOf } from './room-here'
import type { RoomGlance } from './rooms-store'
import './rooms.css'

/**
 * THE ROOM ON ITS SANDBOX'S CARD (redesign 2026-11-30, §3 A): the members as
 * faces, the newest line with who said it and when, how many files changed,
 * and Share for the owner. A sandbox with no room asks for its first share.
 *
 * The card's frame goes into the machine on a press (MachineFrame.tsx): a
 * press here is this line's own and goes no further.
 */

export const ROOM_LINE_COPY = {
  share: 'Share',
  open: 'Open room',
  empty: 'Share this workspace to work on it together',
  inRoom: (count: number): string => (count === 1 ? '1 in the room' : `${count} in the room`),
  changes: (count: number): string => `Changes ${count}`,
  ended: 'This sandbox has ended'
} as const

const stop = (event: React.SyntheticEvent): void => event.stopPropagation()

export function SandboxRoomLine({ room, glance, canShare, now, onShare, onOpen }: {
  room: RoomView | null
  glance: RoomGlance | null
  /** The owner sees Share; a member of a room handed over sees only Open. */
  canShare: boolean
  now: number
  onShare: () => void
  onOpen: () => void
}): React.JSX.Element {
  if (room === null) {
    return (
      <span className="cr-rooms-line" data-room="none" onClick={stop} onPointerDown={stop}>
        <span className="cr-rooms-empty">{ROOM_LINE_COPY.empty}</span>
        {canShare && (
          <button type="button" className="cr-rooms-btn" onClick={onShare}>
            {ROOM_LINE_COPY.share}
          </button>
        )}
      </span>
    )
  }
  const last = glance?.last ?? null
  return (
    <span className="cr-rooms-line" data-room={room.id} data-state={room.state} onClick={stop} onPointerDown={stop}>
      <span className="cr-rooms-row">
        <RoomAvatars members={room.members} owner={room.owner} present={glance?.present ?? []} />
        <small>{ROOM_LINE_COPY.inRoom(room.members.length)}</small>
        <span className="cr-rooms-acts">
          {canShare && room.state === 'open' && (
            <button type="button" className="cr-rooms-btn" onClick={onShare}>
              {ROOM_LINE_COPY.share}
            </button>
          )}
          <button type="button" className="cr-rooms-btn" onClick={onOpen}>
            {ROOM_LINE_COPY.open}
          </button>
        </span>
      </span>
      {room.state === 'ended' && <small className="cr-rooms-quiet">{ROOM_LINE_COPY.ended}</small>}
      {last && (
        <span className="cr-rooms-row cr-rooms-last">
          <span className="cr-rooms-said">
            <b>@{last.author.username}</b>: {last.text}
          </span>
          <small>{ageOf(last.at, now)}</small>
        </span>
      )}
      {glance?.changes !== null && glance?.changes !== undefined && (
        <span className="cr-rooms-row">
          <span>{room.workspace}</span>
          <small>{ROOM_LINE_COPY.changes(glance.changes)}</small>
        </span>
      )}
    </span>
  )
}
