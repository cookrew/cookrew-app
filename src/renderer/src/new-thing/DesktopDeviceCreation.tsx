import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cookrew, type CookrewApi } from '../api'
import { requestAccountSheet } from '../account/open-request'
import { PairPhoneSheet } from '../account/PairPhoneSheet'
import { WatchPairSheet } from '../WatchPairSheet'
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
  readonly open: () => void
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
    <NewDeviceTile key="new-device" onClick={creation.open} />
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
  const [pairing, setPairing] = useState<Extract<DeviceChoice, 'phone' | 'watch'> | null>(null)
  const [pairRevision, setPairRevision] = useState(0)
  const open = useCallback(() => setOwner(panel), [panel])
  const closePairing = (): void => {
    setPairing(null)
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
          options={{ surface: 'desktop', username, watch: typeof api.watchCode === 'function' }}
          onClose={() => setOwner(null)}
          onPair={(choice) => {
            if (choice === 'computer') requestAccountSheet('join-code')
            else setPairing(choice)
          }}
        />
      )}
      {pairing !== null && createPortal(pairing === 'phone' ? <PairPhoneSheet onClose={closePairing} /> : <WatchPairSheet over onClose={closePairing} />, document.body)}
    </DesktopCreationContext.Provider>
  )
}
