import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { DevicesCanvas } from '../zoom/DevicesCanvas'
import { NewDeviceTile, PendingSandboxTile, SandboxOrderAction, SandboxPanelLine } from '../new-thing/DeviceTiles'
import { NewDeviceSheet } from '../new-thing/NewDeviceSheet'
import { createSandboxPanel, pendingSandboxes, removingOf } from '../new-thing/sandbox-panel'
import { RoomsProvider, useRoomsSurface } from '../room/RoomsSurface'
import { accountDevice } from '../account-device'
import { machineBaseOf, relayFetch, relayHeadersFor } from '../machine-scope'
import { relayMachines } from '../relay-machine-call'
import { consoleCloudSandboxes } from './console-cloud-sandboxes'
import { consoleGuestCalls, consoleRooms, passOf } from './console-rooms'
import type { ConsoleParts } from './console-wiring'

type CanvasProps = ComponentProps<typeof DevicesCanvas> & { readonly parts: ConsoleParts; readonly username: string }

/** The console's rooms (console-rooms.ts): the registry with this page's session, and its sandboxes through the relay. */
function useConsoleRooms(parts: ConsoleParts) {
  const { registry, session } = parts
  return useMemo(
    () =>
      consoleRooms({
        registry,
        session,
        machineCall: async (deviceId, method, route, body) => (await relayMachines()).call(deviceId, method, route, body),
        guestCall: consoleGuestCalls({
          mint: async (account, deviceId) => {
            const token = await session.fresh()
            return token === null ? null : passOf(await registry('POST', '/v2/guest-pass', { owner: account, deviceId }, { authorization: `Bearer ${token}` }))
          },
          device: () => accountDevice(),
          base: (deviceId) => machineBaseOf(deviceId),
          headers: () => relayHeadersFor(),
          fetch: relayFetch()
        })
      }),
    [registry, session]
  )
}

function Canvas({ parts, username, ...canvas }: CanvasProps): React.JSX.Element {
  const { devices, registry, session } = parts
  const panel = useMemo(() => createSandboxPanel(consoleCloudSandboxes(registry, session), devices.refresh), [devices, registry, session, username])
  const state = useSyncExternalStore(panel.subscribe, panel.get, panel.get)
  const rooms = useRoomsSurface()
  const [open, setOpen] = useState(false)
  useEffect(() => panel.watch(), [panel])
  const add = (): void => setOpen(true)
  const tiles = pendingSandboxes(state, canvas.machines.map((machine) => machine.view.id)).map((order) => (
    <PendingSandboxTile key={order.id} order={order} busy={state.busy !== null} removing={removingOf(state, order.id)} onRemove={(id) => void panel.end(id)} onDismiss={panel.dismiss} />
  ))

  return (
    <>
      {rooms?.row}
      <DevicesCanvas
        {...canvas}
        onNewDevice={add}
        extras={[...tiles, <NewDeviceTile key="new-device" onClick={add} />]}
        actionOf={(machine) => {
          const order = state.orders.find((item) => item.deviceId === machine.id && item.state !== 'ended' && item.state !== 'failed')
          const room = rooms?.actionOf(machine) ?? null
          if (!order && room === null) return null
          return (
            <>
              {room}
              {order && <SandboxOrderAction order={order} busy={state.busy !== null} removing={removingOf(state, order.id)} onRemove={(id) => void panel.end(id)} />}
            </>
          )
        }}
      />
      {open && <NewDeviceSheet panel={panel} options={{ surface: 'console', username, watch: false }} onClose={() => setOpen(false)} onPair={() => undefined} />}
      {!open && <SandboxPanelLine problem={state.problem} slow={state.slow} notice={state.notice} />}
    </>
  )
}

export default function ConsoleDeviceCanvas(props: CanvasProps): React.JSX.Element {
  const rooms = useConsoleRooms(props.parts)
  return (
    <RoomsProvider transport={rooms} me={props.username}>
      <Canvas {...props} />
    </RoomsProvider>
  )
}
