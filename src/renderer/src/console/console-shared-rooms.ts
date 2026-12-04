import { useEffect, useState } from 'react'
import { parseRoomViews, type RoomView } from '../../../shared/rooms'
import { sameAccount, sharedCanvasMachine, type SharedSandbox } from '../zoom/shared-sandbox'
import type { CanvasMachine } from '../zoom/DevicesCanvas'
import type { ConsoleParts } from './console-wiring'

/**
 * THE CONSOLE'S SHARED SANDBOXES: the Rooms this account is a member of on
 * other accounts' sandboxes (GET /v2/me/rooms), drawn on the Devices canvas
 * as frames of their own (zoom/shared-sandbox.ts) beside the account's
 * machines. Its own chunk, with the canvas's: the first load carries no room
 * (tests/console-first-load.test.ts).
 *
 * The console holds no member's pass, so it reads no agent of a shared
 * sandbox: the frame shows its workspace and says where its agent opens.
 */

/** How often the rooms are read again while the canvas shows (as the desktop's, use-devices-rooms.tsx). */
export const ROOMS_EVERY_MS = 60_000

/** Another account's sandbox, its room open: one this account was let into. */
export const sharedOfRooms = (rooms: readonly RoomView[], username: string): SharedSandbox[] =>
  rooms
    .filter((room) => room.state === 'open' && !sameAccount(room.account, username))
    .map((room) => ({ deviceId: room.deviceId, account: room.account, workspace: room.workspace, state: room.state }))

/** Each shared sandbox as a frame on the canvas; one the account's own list already draws is not drawn twice. */
export function consoleSharedMachines(rooms: readonly RoomView[], username: string, ownIds: readonly string[], selected: string | null): CanvasMachine[] {
  const own = new Set(ownIds.map((id) => id.toLowerCase()))
  return sharedOfRooms(rooms, username)
    .filter((sandbox) => !own.has(sandbox.deviceId.toLowerCase()))
    .map((sandbox) => sharedCanvasMachine(sandbox, null, selected !== null && sandbox.deviceId.toLowerCase() === selected.toLowerCase()))
}

/** May this account be offered an owner's act (Remove, End) on this machine? Never on another account's room. */
export const ownerActsOn = (machineId: string, rooms: readonly RoomView[], username: string): boolean =>
  !rooms.some((room) => room.deviceId.toLowerCase() === machineId.toLowerCase() && !sameAccount(room.account, username))

async function readRooms({ registry, session }: Pick<ConsoleParts, 'registry' | 'session'>): Promise<RoomView[] | null> {
  const token = await session.fresh()
  if (token === null) return null
  const answer = await registry('GET', '/v2/me/rooms', undefined, { authorization: `Bearer ${token}` })
  if (answer.status === 401) session.refused()
  return answer.status === 200 ? parseRoomViews(answer.body) : null
}

/** The account's rooms, read while the canvas shows; the last good read stands through a failed one. */
export function useConsoleRooms(parts: Pick<ConsoleParts, 'registry' | 'session'>): readonly RoomView[] {
  const [rooms, setRooms] = useState<readonly RoomView[]>([])
  useEffect(() => {
    let live = true
    const read = (): void => {
      void readRooms(parts)
        .catch(() => null)
        .then((next) => {
          if (live && next !== null) setRooms(next)
        })
    }
    read()
    const timer = setInterval(read, ROOMS_EVERY_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [parts])
  return rooms
}
