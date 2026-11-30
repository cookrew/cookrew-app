import type { RoomView } from '../../../shared/rooms'
import { RoomAvatar } from './RoomAvatars'
import { ageOf } from './room-here'
import type { RoomGlance } from './rooms-store'
import './rooms.css'

/**
 * ROOMS YOU'RE IN (redesign 2026-11-30, §3 B): at the top of the devices view
 * on both ends, the rooms on other accounts' sandboxes this person is in. Each
 * is its owner's face, the workspace and whose sandbox, its newest line, and
 * Open. Nothing is drawn when there are none. (The account's own sandboxes
 * carry their room on their card instead.)
 */

export const ROOMS_IN_COPY = {
  head: 'Rooms you’re in',
  open: 'Open',
  of: (account: string): string => `@${account}’s`,
  ended: 'ended'
} as const

/** The rooms on sandboxes of other accounts: the ones this person was let into. */
export const roomsYoureIn = (rooms: readonly RoomView[], me: string): RoomView[] => rooms.filter((room) => room.account !== me)

export function RoomsYoureIn({ rooms, me, glances, now, onOpen }: {
  rooms: readonly RoomView[]
  me: string
  glances: Readonly<Record<string, RoomGlance>>
  now: number
  onOpen: (room: RoomView) => void
}): React.JSX.Element | null {
  const mine = roomsYoureIn(rooms, me)
  if (mine.length === 0) return null
  return (
    <section className="cr-rooms-in" aria-label={ROOMS_IN_COPY.head}>
      <header className="cr-rooms-row">
        <b>{ROOMS_IN_COPY.head}</b>
        <small>{mine.length}</small>
      </header>
      {mine.map((room) => {
        const last = glances[room.id]?.last ?? null
        return (
          <div key={room.id} className="cr-rooms-entry" data-room={room.id} data-state={room.state}>
            <span className="cr-rooms-row">
              <RoomAvatar username={room.owner} owner />
              <span className="cr-rooms-name">
                <b>{room.workspace}</b> <small>{ROOMS_IN_COPY.of(room.account)}</small>
                {room.state === 'ended' && <small>{` · ${ROOMS_IN_COPY.ended}`}</small>}
              </span>
              <button type="button" className="cr-rooms-btn" onClick={() => onOpen(room)}>
                {ROOMS_IN_COPY.open}
              </button>
            </span>
            {last && (
              <span className="cr-rooms-row cr-rooms-last">
                <span className="cr-rooms-said">
                  <b>@{last.author.username}</b>: {last.text}
                </span>
                <small>{ageOf(last.at, now)}</small>
              </span>
            )}
          </div>
        )
      })}
    </section>
  )
}
