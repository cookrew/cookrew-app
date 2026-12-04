import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { DevicesCanvas } from '../zoom/DevicesCanvas'
import { NewDeviceTile, PendingSandboxTile, SandboxOrderAction, SandboxPanelLine } from '../new-thing/DeviceTiles'
import { NewDeviceSheet } from '../new-thing/NewDeviceSheet'
import { createSandboxPanel, pendingSandboxes, removingOf } from '../new-thing/sandbox-panel'
import { consoleCloudSandboxes } from './console-cloud-sandboxes'
import { consoleSharedMachines, ownerActsOn, useConsoleRooms } from './console-shared-rooms'
import type { ConsoleParts } from './console-wiring'

export default function ConsoleDeviceCanvas({ parts, username, selectedSandbox = null, ...canvas }: ComponentProps<typeof DevicesCanvas> & {
  readonly parts: ConsoleParts
  readonly username: string
  /** The shared sandbox the address names (?sandbox=): its frame is marked. */
  readonly selectedSandbox?: string | null
}): React.JSX.Element {
  const { devices, registry, session, router } = parts
  const panel = useMemo(() => createSandboxPanel(consoleCloudSandboxes(registry, session), devices.refresh), [devices, registry, session, username])
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  const [open, setOpen] = useState(false)
  useEffect(() => panel.watch(), [panel])
  // OTHER ACCOUNTS' SANDBOXES THIS ONE IS IN A ROOM ON: frames of their own, after the account's machines.
  const rooms = useConsoleRooms(parts)
  const ownIds = canvas.machines.map((machine) => machine.view.id)
  const shared = consoleSharedMachines(rooms, username, ownIds, selectedSandbox)
  const add = (): void => setOpen(true)
  const drawnIds = [...ownIds, ...shared.map((machine) => machine.view.id)]
  const tiles = pendingSandboxes(state, drawnIds).map((order) => (
    <PendingSandboxTile key={order.id} order={order} busy={state.busy !== null} removing={removingOf(state, order.id)} onRemove={(id) => void panel.end(id)} onDismiss={panel.dismiss} />
  ))

  return (
    <>
      <DevicesCanvas
        {...canvas}
        machines={[...canvas.machines, ...shared]}
        // A shared sandbox is selected, not entered: the console has no member's view of it.
        onShared={(id) => router.go({ kind: 'devices', selectedSandbox: id })}
        onNewDevice={add}
        extras={[...tiles, <NewDeviceTile key="new-device" onClick={add} />]}
        actionOf={(machine) => {
          // Never on a machine that is another account's room, even were the account's list to carry it.
          if (!ownerActsOn(machine.id, rooms, username)) return null
          const order = state.orders.find((item) => item.deviceId === machine.id && item.state !== 'ended' && item.state !== 'failed')
          return order && <SandboxOrderAction order={order} busy={state.busy !== null} onRemove={(id) => void panel.end(id)} />
        }}
      />
      {open && <NewDeviceSheet panel={panel} options={{ surface: 'console', username, watch: false }} onClose={() => setOpen(false)} onPair={() => undefined} />}
      {!open && <SandboxPanelLine problem={state.problem} slow={state.slow} notice={state.notice} />}
    </>
  )
}
