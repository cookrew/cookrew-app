import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { RoomRow } from '../../../shared/room-chat'
import type { CookrewApi } from '../api'
import type { SharedAgent, SharedSandbox } from '../zoom/shared-sandbox'
import { MachineRoomRow, roomOfMachine } from './MachineRoomRow'
import { RoomShareSheet } from './RoomShareSheet'
import type { SharedFrame } from './SharedSandboxFrames'
import { SheetPortal } from './sheet-portal'
import { memberRoomPlace } from './member-room-place'

/**
 * ROOMS AT THE DEVICES STOP (Room UX v5), from one read of every room this
 * account is in (main/room/room-chat.ts · rooms, chat:rooms):
 *
 *   actionOf(machine)   the room row on this account's own sandbox's card (MachineRoomRow)
 *   shared              others' sandboxes this account is a member of, each with the agents
 *                       its room lets a member see: frames on the stop (SharedSandboxFrames.tsx)
 *   openShared(id)      the member's view of one (MemberRoomView.tsx)
 *   overlays            the Share sheet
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
  readonly shared: readonly SharedFrame[]
  readonly openShared: (deviceId: string) => void
  readonly overlays: ReactNode
}

/** A member's open rooms: other accounts' sandboxes shared with this one (a row's `owner` is the sandbox's account). */
export const sharedOfRows = (rows: readonly RoomRow[]): SharedSandbox[] =>
  rows.filter((row) => row.role === 'member' && row.state === 'open').map((row) => ({ deviceId: row.deviceId, account: row.owner, workspace: row.workspace, state: row.state }))

/** The agents a member may see on a room's sandbox (its cards list), or null when it could not be read. */
async function agentsOf(api: Pick<CookrewApi, 'chatCards'>, deviceId: string): Promise<readonly SharedAgent[] | null> {
  const answer = await api.chatCards?.(deviceId).catch(() => null)
  if (!answer?.ok) return null
  return answer.value.cards.flatMap((card) => (card.kind === 'agent' ? [{ id: card.id, name: card.name, status: card.status }] : []))
}

export function useDevicesRooms(api: Pick<CookrewApi, 'chatRooms' | 'chatRoom' | 'chatShare' | 'chatLeave' | 'chatCards'>, showing: boolean): DevicesRooms {
  const [rooms, setRooms] = useState<readonly RoomRow[]>([])
  const [agents, setAgents] = useState<ReadonlyMap<string, readonly SharedAgent[]>>(new Map())
  const [sharing, setSharing] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((n) => n + 1), [])
  useEffect(() => {
    if (!showing || !api.chatRooms) return undefined
    let live = true
    const read = (): void => {
      api.chatRooms?.().then(
        (answer) => {
          if (!live || !answer.ok) return
          setRooms(answer.value)
          // Each shared sandbox's agents, through its room (a member's pass: main/room/guest-client.ts).
          void Promise.all(sharedOfRows(answer.value).map(async (one) => [one.deviceId, await agentsOf(api, one.deviceId)] as const)).then((found) => {
            if (live) setAgents(new Map(found.flatMap(([id, list]) => (list === null ? [] : [[id, list] as const]))))
          })
        },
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
      // A machine of this account: only its own room draws here (a member's room is a frame of its own: SharedSandboxFrames.tsx).
      const own = room?.role === 'owner' ? room : null
      if (own === null && !sandbox) return null
      const key = `${machine.id}|${sandbox}`
      if (!made.has(key)) {
        made.set(key, <MachineRoomRow room={own} sandbox={sandbox} onShare={() => setSharing(machine.id)} onOpen={() => undefined} />)
      }
      return made.get(key)
    }
  }, [rooms])

  // Kept once read, as the account's machines are: the row does not reflow as the camera leaves the stop.
  const shared = useMemo((): SharedFrame[] => sharedOfRows(rooms).map((sandbox) => ({ sandbox, agents: agents.get(sandbox.deviceId) ?? null })), [rooms, agents])
  const openShared = useCallback(
    (deviceId: string): void => {
      const row = roomOfMachine(rooms, deviceId)
      if (row !== null && row.role === 'member') memberRoomPlace.open(row)
    },
    [rooms]
  )

  const overlays = (
    <>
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
  return { actionOf, shared, openShared, overlays }
}
