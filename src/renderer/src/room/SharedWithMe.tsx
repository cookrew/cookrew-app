import { useEffect, useMemo, useState } from 'react'
import { cookrew, type CookrewApi } from '../api'
import type { GuestRoom } from '../../../shared/room'
import { RoomView } from './RoomView'
import { guestTransport } from './room-transport'
import '../routing/devices-guide.css'

/**
 * SHARED WITH ME (S6), under the account's sandboxes in Launch settings: the
 * rooms other accounts made this person a guest of, each with Open. Nothing
 * is drawn when there are none.
 */

export const SHARED_COPY = {
  head: 'Shared with me',
  lede: 'Sandbox rooms other people let you into. Their agent answers a line that says @agent.',
  open: 'Open room',
  of: (owner: string): string => `@${owner}’s`,
  offline: 'offline'
} as const

type SharedApi = Pick<CookrewApi, 'roomList' | 'roomOpen' | 'roomMessages' | 'roomSend' | 'roomDiff' | 'roomWatch' | 'roomUnwatch' | 'onRoomEvent' | 'callMachine'>

/** How often the list is asked again while it is on screen. */
const READ_EVERY_MS = 60_000

export function SharedWithMeView({ rooms, api }: { rooms: readonly GuestRoom[]; api: SharedApi }): React.JSX.Element | null {
  const [open, setOpen] = useState<GuestRoom | null>(null)
  const transport = useMemo(() => (open ? guestTransport(api, open.owner, open.deviceId) : null), [api, open])
  if (rooms.length === 0) return null
  return (
    <section className="cr-devices cr-shared-rooms" aria-label={SHARED_COPY.head}>
      <div className="cr-routing-seg">{SHARED_COPY.head}</div>
      <p className="small">{SHARED_COPY.lede}</p>
      <div className="cr-devices-step">
        {rooms.map((room) => (
          <div key={`${room.owner}/${room.deviceId}`} className="cr-devices-use" data-room={room.deviceId}>
            <span>
              <b>{room.name}</b> <small>{SHARED_COPY.of(room.owner)}</small>
              {room.online === false && <small>{` · ${SHARED_COPY.offline}`}</small>}
            </span>
            <button type="button" className="cr-routing-btn" onClick={() => setOpen(room)}>
              {SHARED_COPY.open}
            </button>
          </div>
        ))}
      </div>
      {open && transport && <RoomView title={open.name} transport={transport} onClose={() => setOpen(null)} />}
    </section>
  )
}

export function SharedWithMeSection(): React.JSX.Element | null {
  const [api] = useState<SharedApi | null>(() => (typeof window === 'undefined' ? null : (cookrew() as SharedApi)))
  const [rooms, setRooms] = useState<readonly GuestRoom[]>([])
  useEffect(() => {
    if (!api?.roomList) return undefined
    const read = (): void => {
      void api.roomList?.().then(
        (answer) => setRooms(answer.ok ? answer.rooms : []),
        () => setRooms([])
      )
    }
    read()
    const timer = setInterval(read, READ_EVERY_MS)
    return () => clearInterval(timer)
  }, [api])
  if (!api) return null
  return <SharedWithMeView rooms={rooms} api={api} />
}
