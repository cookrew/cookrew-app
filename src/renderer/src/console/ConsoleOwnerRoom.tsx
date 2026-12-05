import { useMemo } from 'react'
import type { SandboxOrder } from '../../../shared/cloud'
import type { RoomView } from '../../../shared/rooms'
import { SandboxOrderAction } from '../new-thing/DeviceTiles'
import { MachineRoomRow } from '../room-chat/MachineRoomRow'
import { RoomShareSheet } from '../room-chat/RoomShareSheet'
import { SheetPortal } from '../room-chat/sheet-portal'
import { machineCaller } from '../zoom/machine-caller'
import type { MachineView } from '../zoom/zoom-model'
import { createConsoleOwnerRoomApi, ownRoomRowOf } from './console-owner-room'
import { ownerActsOn } from './console-shared-rooms'
import type { ConsoleParts } from './console-wiring'
// The Share sheet is drawn in the wall's sheet language, which the console's first load does not carry.
import '../workspace-wall.css'
import './console-owner-room.css'

/**
 * A SANDBOX'S ROOM ON THE CONSOLE'S CANVAS, AS THE DESKTOP DRAWS IT
 * (room-chat/use-devices-rooms.tsx · actionOf): under an own sandbox's name,
 * its room's avatars and SHARE; SHARE opens the desktop's Share sheet. Its
 * Remove (a cloud order's end) is no longer under the name: it is in that
 * sheet's foot, beside Close. A machine that is no sandbox, or another
 * account's, gets nothing.
 */

/** The live cloud order behind a machine, if any (ended and failed ones are not). */
export const liveOrderOf = (orders: readonly SandboxOrder[], machineId: string): SandboxOrder | undefined =>
  orders.find((item) => item.deviceId === machineId && item.state !== 'ended' && item.state !== 'failed')

/** What hangs under a machine's name on the console's canvas: its room row, or nothing. */
export function consoleMachineAction(
  machine: Pick<MachineView, 'id' | 'sandboxOn' | 'sandboxCloud'>,
  at: { readonly rooms: readonly RoomView[]; readonly username: string; readonly orders: readonly SandboxOrder[]; readonly onShare: (machineId: string) => void }
): React.ReactNode {
  // Never on a machine that is another account's room, even were the account's list to carry it.
  if (!ownerActsOn(machine.id, at.rooms, at.username)) return null
  const room = ownRoomRowOf(at.rooms, at.username, machine.id)
  const sandbox = Boolean(machine.sandboxOn || machine.sandboxCloud || liveOrderOf(at.orders, machine.id))
  if (room === null && !sandbox) return null
  return <MachineRoomRow room={room} sandbox={sandbox} onShare={() => at.onShare(machine.id)} onOpen={() => undefined} />
}

/** The Share sheet of one own sandbox, its Remove in the foot when a cloud order stands behind it. */
export function ConsoleRoomSheet({ parts, username, deviceId, order, busy, removing, onRemove, onClose }: {
  readonly parts: Pick<ConsoleParts, 'registry' | 'session'>
  readonly username: string
  readonly deviceId: string
  readonly order: SandboxOrder | undefined
  readonly busy: boolean
  readonly removing: boolean
  readonly onRemove: (orderId: string) => void
  readonly onClose: () => void
}): React.JSX.Element {
  const api = useMemo(
    () =>
      createConsoleOwnerRoomApi({
        registry: parts.registry,
        session: parts.session,
        username,
        // The page's relay, keyed by machine (ConsoleDevicesView.tsx hands it in while the canvas shows).
        call: async (id, method, route, body) => (await machineCaller()?.(id, method, route, body)) ?? { status: 0, body: null }
      }),
    [parts.registry, parts.session, username]
  )
  return (
    <SheetPortal>
      <RoomShareSheet
        api={api}
        deviceId={deviceId}
        onClose={onClose}
        foot={order && <SandboxOrderAction order={order} busy={busy} removing={removing} onRemove={onRemove} />}
      />
    </SheetPortal>
  )
}
