import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { DevicesCanvas } from '../zoom/DevicesCanvas'
import { NewDeviceTile, PendingSandboxTile, SandboxOrderAction, SandboxPanelLine } from '../new-thing/DeviceTiles'
import { NewDeviceSheet } from '../new-thing/NewDeviceSheet'
import { createSandboxPanel, pendingSandboxes, removingOf } from '../new-thing/sandbox-panel'
import { consoleCloudSandboxes } from './console-cloud-sandboxes'
import type { ConsoleParts } from './console-wiring'

export default function ConsoleDeviceCanvas({ parts, username, ...canvas }: ComponentProps<typeof DevicesCanvas> & {
  readonly parts: ConsoleParts
  readonly username: string
}): React.JSX.Element {
  const { devices, registry, session } = parts
  const panel = useMemo(() => createSandboxPanel(consoleCloudSandboxes(registry, session), devices.refresh), [devices, registry, session, username])
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  const [open, setOpen] = useState(false)
  useEffect(() => panel.watch(), [panel])
  const add = (): void => setOpen(true)
  const tiles = pendingSandboxes(state, canvas.machines.map((machine) => machine.view.id)).map((order) => (
    <PendingSandboxTile key={order.id} order={order} busy={state.busy !== null} removing={removingOf(state, order.id)} onRemove={(id) => void panel.end(id)} onDismiss={panel.dismiss} />
  ))

  return (
    <>
      <DevicesCanvas
        {...canvas}
        onNewDevice={add}
        extras={[...tiles, <NewDeviceTile key="new-device" onClick={add} />]}
        actionOf={(machine) => {
          const order = state.orders.find((item) => item.deviceId === machine.id && item.state !== 'ended' && item.state !== 'failed')
          return order && <SandboxOrderAction order={order} busy={state.busy !== null} onRemove={(id) => void panel.end(id)} />
        }}
      />
      {open && <NewDeviceSheet panel={panel} options={{ surface: 'console', username, watch: false }} onClose={() => setOpen(false)} onPair={() => undefined} />}
      {!open && <SandboxPanelLine problem={state.problem} slow={state.slow} notice={state.notice} />}
    </>
  )
}
