import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { DevicesCanvas } from '../zoom/DevicesCanvas'
import { NewDeviceTile, PendingSandboxTile, SandboxPanelLine } from '../new-thing/DeviceTiles'
import { NewDeviceSheet } from '../new-thing/NewDeviceSheet'
import { createSandboxPanel, pendingSandboxes, removingOf } from '../new-thing/sandbox-panel'
import { consoleCloudSandboxes } from './console-cloud-sandboxes'
import { consoleSharedMachines, sharedOfRooms, useConsoleRooms, useSharedAgents } from './console-shared-rooms'
import { ConsoleRoomSheet, consoleMachineAction, liveOrderOf } from './ConsoleOwnerRoom'
import type { ConsoleParts } from './console-wiring'

export default function ConsoleDeviceCanvas({ parts, username, selectedSandbox = null, onSharedCount, ...canvas }: ComponentProps<typeof DevicesCanvas> & {
  readonly parts: ConsoleParts
  readonly username: string
  /** The shared sandbox the address names (?sandbox=): its frame is marked. */
  readonly selectedSandbox?: string | null
  /** How many other accounts' sandboxes are drawn, told whenever it changes. */
  readonly onSharedCount?: (count: number) => void
}): React.JSX.Element {
  const { devices, registry, session, router } = parts
  const panel = useMemo(() => createSandboxPanel(consoleCloudSandboxes(registry, session), devices.refresh), [devices, registry, session, username])
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  const [open, setOpen] = useState(false)
  useEffect(() => panel.watch(), [panel])
  // OTHER ACCOUNTS' SANDBOXES THIS ONE IS IN A ROOM ON: frames of their own, after the account's machines.
  // Read again once the Share sheet closes: its members may have changed.
  const [roomsRead, setRoomsRead] = useState(0)
  const rooms = useConsoleRooms(parts, roomsRead)
  // The own sandbox whose Share sheet is up (its room row's SHARE, as on the desktop).
  const [sharing, setSharing] = useState<string | null>(null)
  const ownIds = canvas.machines.map((machine) => machine.view.id)
  const agents = useSharedAgents(parts, sharedOfRooms(rooms, username))
  const shared = consoleSharedMachines(rooms, username, ownIds, selectedSandbox, agents)
  useEffect(() => onSharedCount?.(shared.length), [onSharedCount, shared.length])
  const add = (): void => setOpen(true)
  const sharingOrder = sharing === null ? undefined : liveOrderOf(state.orders, sharing)
  const drawnIds = [...ownIds, ...shared.map((machine) => machine.view.id)]
  const tiles = pendingSandboxes(state, drawnIds).map((order) => (
    <PendingSandboxTile key={order.id} order={order} busy={state.busy !== null} removing={removingOf(state, order.id)} onRemove={(id) => void panel.end(id)} onDismiss={panel.dismiss} />
  ))

  return (
    <>
      <DevicesCanvas
        {...canvas}
        machines={[...canvas.machines, ...shared]}
        // A shared sandbox is not entered as a machine of the account: selected, its Room opens (SelectedSandbox.tsx).
        onShared={(id) => router.go({ kind: 'devices', selectedSandbox: id })}
        onNewDevice={add}
        extras={[...tiles, <NewDeviceTile key="new-device" onClick={add} />]}
        // The desktop's room row under an own sandbox's name: its avatars and SHARE (its Remove is in the sheet).
        actionOf={(machine) => consoleMachineAction(machine, { rooms, username, orders: state.orders, onShare: setSharing })}
      />
      {sharing !== null && (
        <ConsoleRoomSheet
          parts={parts}
          username={username}
          deviceId={sharing}
          order={sharingOrder}
          busy={state.busy !== null}
          removing={sharingOrder !== undefined && removingOf(state, sharingOrder.id)}
          // Removed, the sandbox goes: its sheet goes with it rather than reading a room being torn down.
          // What the Remove did is said on the canvas's line (SandboxPanelLine), as before.
          onRemove={(id) => {
            void panel.end(id)
            setSharing(null)
            setRoomsRead((n) => n + 1)
          }}
          onClose={() => {
            setSharing(null)
            setRoomsRead((n) => n + 1)
          }}
        />
      )}
      {open && <NewDeviceSheet panel={panel} options={{ surface: 'console', username, watch: false }} onClose={() => setOpen(false)} onPair={() => undefined} />}
      {!open && <SandboxPanelLine problem={state.problem} slow={state.slow} notice={state.notice} />}
    </>
  )
}
