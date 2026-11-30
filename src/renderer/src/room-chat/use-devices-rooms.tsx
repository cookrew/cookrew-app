import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { RoomRow } from '../../../shared/room-chat'
import type { CookrewApi } from '../api'
import { MachineRoomRow, roomOfMachine } from './MachineRoomRow'
import { MemberRoomsShelf } from './MemberRoomsShelf'
import { RoomShareSheet } from './RoomShareSheet'
import { SheetPortal } from './sheet-portal'
import { memberRoomPlace } from './member-room-place'

/**
 * ROOMS AT THE DEVICES STOP (Room UX v5), from one read of every room this
 * account is in (main/room/room-chat.ts · rooms, chat:rooms):
 *
 *   actionOf(machine)   the room row on this account's own sandbox's card (MachineRoomRow)
 *   overlays            Shared with you (others' rooms) and the Share sheet
 *
 * Read while the stop shows, every minute, and again after the sheet closes.
 */

/** How often the rooms are read again while the stop shows. */
export const ROOMS_EVERY_MS = 60_000

export interface DevicesMachine {
  readonly id: string
  readonly sandboxOn?: string | null
  readonly sandboxCloud?: string | null
}

export interface DevicesRooms {
  readonly actionOf: (machine: DevicesMachine) => ReactNode
  readonly overlays: ReactNode
}

export function useDevicesRooms(api: Pick<CookrewApi, 'chatRooms' | 'chatRoom' | 'chatShare' | 'chatLeave'>, showing: boolean): DevicesRooms {
  const [rooms, setRooms] = useState<readonly RoomRow[]>([])
  const [sharing, setSharing] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((n) => n + 1), [])
  useEffect(() => {
    if (!showing || !api.chatRooms) return undefined
    let live = true
    const read = (): void => {
      api.chatRooms?.().then(
        (answer) => live && answer.ok && setRooms(answer.value),
        () => undefined
      )
    }
    read()
    const timer = setInterval(read, ROOMS_EVERY_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [api, showing, tick])

  // One element per machine while the rooms stand still: the frames are memoised on their props.
  const actionOf = useMemo(() => {
    const made = new Map<string, ReactNode>()
    return (machine: DevicesMachine): ReactNode => {
      const sandbox = Boolean(machine.sandboxOn || machine.sandboxCloud)
      const room = roomOfMachine(rooms, machine.id)
      // A machine of this account: only its own room draws here (a member's room is on Shared with you).
      const own = room?.role === 'owner' ? room : null
      if (own === null && !sandbox) return null
      const key = `${machine.id}|${sandbox}`
      if (!made.has(key)) {
        made.set(key, <MachineRoomRow room={own} sandbox={sandbox} onShare={() => setSharing(machine.id)} onOpen={() => undefined} />)
      }
      return made.get(key)
    }
  }, [rooms])

  const overlays = (
    <>
      <MemberRoomsShelf rooms={rooms} showing={showing} onOpen={(room) => memberRoomPlace.open(room)} />
      {sharing !== null && (
        <SheetPortal>
          <RoomShareSheet
            api={api}
            deviceId={roomOfMachine(rooms, sharing)?.deviceId ?? sharing}
            onClose={() => {
              setSharing(null)
              refresh()
            }}
          />
        </SheetPortal>
      )}
    </>
  )
  return { actionOf, overlays }
}
