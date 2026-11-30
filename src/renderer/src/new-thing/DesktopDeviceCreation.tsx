import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cookrew, type CookrewApi } from '../api'
import { requestAccountSheet } from '../account/open-request'
import { sharedZoomFleet } from '../zoom/use-zoom-fleet'
import { NewDeviceSheet, type DeviceChoice } from './NewDeviceSheet'
import { NewDeviceTile, PendingSandboxTile, SandboxPanelLine } from './DeviceTiles'
import { createSandboxPanel, pendingSandboxes, removingOf, type SandboxPanel, type SandboxTransport } from './sandbox-panel'

function desktopSandboxes(api: CookrewApi): SandboxTransport | null {
  const { cloudSandboxProviders, cloudSandboxOrder, cloudSandboxOrders, cloudSandboxEnd } = api
  if (!cloudSandboxProviders || !cloudSandboxOrder || !cloudSandboxOrders || !cloudSandboxEnd) return null
  const answer = async <T,>(call: Promise<{ ok: true; value: T } | { ok: false; why: string } | { ok: false; reason: string }>) => {
    const result = await call
    return !result.ok && 'reason' in result ? { ok: false as const, why: 'This window cannot order sandboxes.' } : result
  }
  return {
    providers: () => answer(cloudSandboxProviders()),
    orders: () => answer(cloudSandboxOrders()),
    order: (input) => answer(cloudSandboxOrder(input)),
    end: (id) => answer(cloudSandboxEnd(id))
  }
}

interface DesktopCreation {
  readonly panel: SandboxPanel
  /** The New device dialog, on a tile when one is named (⋯ → Apple Watch opens it on the watch). */
  readonly open: (choice?: DeviceChoice | unknown) => void
  readonly pairRevision: number
}

const DesktopCreationContext = createContext<DesktopCreation | null>(null)
export const useDesktopDeviceCreation = (): DesktopCreation | null => useContext(DesktopCreationContext)

const noSubscribe = (): (() => void) => () => undefined
const noState = (): null => null

export function useDesktopDeviceTiles(machineIds: readonly string[]) {
  const creation = useDesktopDeviceCreation()
  const panel = creation?.panel
  const state = useSyncExternalStore(panel?.subscribe ?? noSubscribe, panel?.get ?? noState, panel?.get ?? noState)
  const tiles = !creation || !panel || !state ? [] : [
    ...pendingSandboxes(state, machineIds).map((order) => (
      <PendingSandboxTile key={order.id} order={order} busy={state.busy !== null} removing={removingOf(state, order.id)} onRemove={(id) => void panel.end(id)} onDismiss={panel.dismiss} />
    )),
    <NewDeviceTile key="new-device" onClick={() => creation.open()} />
  ]
  // The one line where the list is: a refusal, a slow end, or what a Remove did (DeviceTiles.tsx).
  const line = state ? <SandboxPanelLine problem={state.problem} slow={state.slow} notice={state.notice} /> : null
  return { tiles, open: creation?.open, line }
}

export function DesktopDeviceCreation({ username, children }: { readonly username: string | null; readonly children: ReactNode }): React.JSX.Element {
  const api = cookrew()
  const transport = useMemo(() => desktopSandboxes(api), [api])
  const panel = useMemo(() => transport && createSandboxPanel(transport, () => sharedZoomFleet().resume()), [transport, username])
  const [owner, setOwner] = useState<SandboxPanel | null>(null)
  const [initial, setInitial] = useState<DeviceChoice | undefined>(undefined)
  const [pairRevision, setPairRevision] = useState(0)
  // Handed straight to an onClick by some callers: anything but a tile's name opens on the default.
  const open = useCallback((choice?: unknown) => {
    setInitial(choice === 'cloud' || choice === 'computer' || choice === 'phone' || choice === 'watch' ? choice : undefined)
    setOwner(panel)
  }, [panel])
  // A device paired in the dialog joins the account a moment later: the lists read again.
  const close = (): void => {
    setOwner(null)
    setPairRevision((previous) => previous + 1)
  }
  useEffect(() => {
    if (username) return panel?.watch()
    return undefined
  }, [panel, username])
  const value = useMemo(() => panel && { panel, open, pairRevision }, [panel, open, pairRevision])
  return (
    <DesktopCreationContext.Provider value={value}>
      {children}
      {panel && owner === panel && (
        <NewDeviceSheet
          panel={panel}
          initial={initial}
          options={{ surface: 'desktop', username, watch: typeof api.watchCode === 'function' }}
          onClose={close}
          // Reached only signed out: every pair code is the account's, so signing in comes first.
          onPair={() => requestAccountSheet('profile')}
        />
      )}
    </DesktopCreationContext.Provider>
  )
}
