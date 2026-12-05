import { useEffect, useState } from 'react'
import { parseRoomViews, type RoomView } from '../../../shared/rooms'
import { agentsOf } from '../room-chat/shared-agents'
import { sameAccount, sharedCanvasMachine, type SharedAgent, type SharedSandbox } from '../zoom/shared-sandbox'
import type { CanvasMachine } from '../zoom/DevicesCanvas'
import { consoleRoomOf } from './console-room-wiring'
import type { ConsoleParts } from './console-wiring'

/**
 * THE CONSOLE'S SHARED SANDBOXES: the Rooms this account is a member of on
 * other accounts' sandboxes (GET /v2/me/rooms), drawn on the Devices canvas
 * as frames of their own (zoom/shared-sandbox.ts) beside the account's
 * machines. Its own chunk, with the canvas's: the first load carries no room
 * (tests/console-first-load.test.ts).
 *
 * Each frame shows the agents its Room lets a member see, read with this
 * page's member line (console-room-wiring.ts), as the desktop reads them; a
 * press opens that Room here (SelectedSandbox.tsx).
 */

/** How often the rooms are read again while the canvas shows (as the desktop's, use-devices-rooms.tsx). */
export const ROOMS_EVERY_MS = 60_000

/** Another account's sandbox, its room open: one this account was let into. */
export const sharedOfRooms = (rooms: readonly RoomView[], username: string): SharedSandbox[] =>
  rooms
    .filter((room) => room.state === 'open' && !sameAccount(room.account, username))
    .map((room) => ({ deviceId: room.deviceId, account: room.account, workspace: room.workspace, state: room.state }))

/** Each shared sandbox as a frame on the canvas, with its agents when read; one the account's own list already draws is not drawn twice. */
export function consoleSharedMachines(
  rooms: readonly RoomView[],
  username: string,
  ownIds: readonly string[],
  selected: string | null,
  agents: ReadonlyMap<string, readonly SharedAgent[]> = new Map()
): CanvasMachine[] {
  const own = new Set(ownIds.map((id) => id.toLowerCase()))
  return sharedOfRooms(rooms, username)
    .filter((sandbox) => !own.has(sandbox.deviceId.toLowerCase()))
    .map((sandbox) => sharedCanvasMachine(sandbox, agents.get(sandbox.deviceId) ?? null, selected !== null && sandbox.deviceId.toLowerCase() === selected.toLowerCase()))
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

/**
 * The account's rooms, read while the canvas shows; the last good read stands through a failed one.
 * A new `again` reads them at once (the Share sheet closed: its members may have changed).
 */
export function useConsoleRooms(parts: Pick<ConsoleParts, 'registry' | 'session'>, again = 0): readonly RoomView[] {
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
  }, [parts, again])
  return rooms
}

/**
 * The agents of each shared sandbox, read with this page's member line whenever the rooms are read;
 * the last good read of each stands through a failed one, and a sandbox no longer shared is dropped.
 */
export function useSharedAgents(parts: ConsoleParts, sandboxes: readonly SharedSandbox[]): ReadonlyMap<string, readonly SharedAgent[]> {
  const [agents, setAgents] = useState<ReadonlyMap<string, readonly SharedAgent[]>>(new Map())
  const ids = sandboxes.map((one) => one.deviceId).join(',')
  useEffect(() => {
    const wanted = ids === '' ? [] : ids.split(',')
    if (wanted.length === 0) return undefined
    let live = true
    const { api } = consoleRoomOf(parts)
    const read = (): void => {
      void Promise.all(wanted.map(async (id) => [id, await agentsOf(api, id)] as const)).then((found) => {
        if (!live) return
        setAgents((held) => new Map(found.flatMap(([id, list]) => (list !== null ? [[id, list] as const] : held.has(id) ? [[id, held.get(id) ?? []] as const] : []))))
      })
    }
    read()
    const timer = setInterval(read, ROOMS_EVERY_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [parts, ids])
  return agents
}
