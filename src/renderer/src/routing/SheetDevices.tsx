// DEVICES IN LAUNCH SETTINGS (owner, 2026-11-30): the places that listed devices here
// — Your computers' four-step guide, Sandboxes, Cookrew Cloud's sandboxes — are one
// list now, read from the feed the Devices stop draws, and one way to add a device:
// the New device sheet. Nothing here sets up or ends a sandbox; that is the Devices
// stop and the New device sheet's own work.
//
// ONLY WHAT CAN RUN COOKREW. The account's desktop list is exactly that: a computer,
// or a sandbox on one. A phone, a watch or a browser runs the console and nothing
// else, so it is a control device and has no row here — it is revoked in the account's
// own Devices tab, where every device of the account is listed.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { cookrew, type CookrewApi } from '../api'
import { useDesktopDeviceCreation } from '../new-thing/DesktopDeviceCreation'
import type { AccountMachine } from '../../../shared/zoom-fleet'
import type { MagpieRemoteState, MagpieRemoteStore } from './magpie-remote-store'
import { magpieRemoteStoreFor } from './magpie-remote-store'
import { Section } from '../launch-section'

export const SHEET_DEVICES_COPY = {
  HEAD: 'Devices',
  THIS: 'This computer',
  ONLINE: 'online',
  OFFLINE: 'offline',
  NO_WORKSPACES: 'No workspaces yet',
  SANDBOX_ON: (host: string): string => `Sandbox on ${host}`,
  CLOUD: (account: string): string => `Cloud sandbox · ${account}`,
  UNKNOWN_HOST: 'another computer',
  ADD: 'New device',
  ADD_NOTE: 'Another computer, or a cloud sandbox on Cookrew Cloud.',
  USE: 'Use its Magpie',
  STOP: 'Stop using',
  CONNECTING: 'Connecting…',
  USING: (providerId: string): string => `Models as ${providerId}/…`,
  NOT_READ: 'Your computers could not be listed: this window cannot ask.',
  NO_ANSWER: 'Your computers could not be listed: cookrew.dev did not answer.',
  REFUSED: 'Your computers could not be listed: cookrew.dev refused.',
  UNREADABLE: 'Your computers could not be listed: cookrew.dev sent an answer this app cannot read.',
  FAILED: 'Your computers could not be listed.'
} as const

const REFUSAL: Readonly<Record<string, string>> = {
  'signed-out': 'Sign in to list your computers.',
  unavailable: SHEET_DEVICES_COPY.NOT_READ,
  offline: SHEET_DEVICES_COPY.NO_ANSWER,
  refused: SHEET_DEVICES_COPY.REFUSED,
  malformed: SHEET_DEVICES_COPY.UNREADABLE,
  failed: SHEET_DEVICES_COPY.FAILED
}

/**
 * This computer, then the other computers, then the sandboxes (a sandbox is a computer
 * the account made inside a VM, not a place to run more); online first, then by name, so
 * the list never moves a row on its own.
 */
const rank = (m: AccountMachine): number => (m.current ? 0 : m.sandbox ? 2 : 1)
export function sheetDeviceRows(machines: readonly AccountMachine[]): readonly AccountMachine[] {
  return [...machines].sort((a, b) => rank(a) - rank(b) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
}

/** What a row says under its name: whose sandbox it is, then what it holds. */
export function sheetDeviceCaption(machine: AccountMachine, nameOf: (id: string) => string | null): string {
  const whose = machine.sandbox?.hostedBy
    ? SHEET_DEVICES_COPY.CLOUD(machine.sandbox.hostedBy.account)
    : machine.sandbox
      ? SHEET_DEVICES_COPY.SANDBOX_ON(nameOf(machine.sandbox.by) ?? SHEET_DEVICES_COPY.UNKNOWN_HOST)
      : null
  // A sandbox with nothing in it yet needs no second line about that; a computer does.
  const holds =
    machine.workspaces.length === 0
      ? whose === null
        ? SHEET_DEVICES_COPY.NO_WORKSPACES
        : null
      : `${machine.workspaces.length} ${machine.workspaces.length === 1 ? 'workspace' : 'workspaces'}`
  return [whose, holds].filter((part) => part !== null).join(' · ')
}

export interface SheetDevicesViewProps {
  readonly machines: readonly AccountMachine[]
  readonly problem: string | null
  /** The other computers' Magpie state; null on a bridge without the call. */
  readonly remote: MagpieRemoteState | null
  readonly onUse: (id: string, name: string) => void
  readonly onStop: (id: string) => void
  /** The New device sheet; absent where this surface cannot open it. */
  readonly onNew?: () => void
}

export function SheetDevicesView({ machines, problem, remote, onUse, onStop, onNew }: SheetDevicesViewProps): React.JSX.Element {
  const rows = sheetDeviceRows(machines)
  const nameOf = (id: string): string | null => machines.find((m) => m.id === id)?.name ?? null
  const desktops = remote?.list?.desktops ?? []
  return (
    <section className="ls-devices" aria-label={SHEET_DEVICES_COPY.HEAD}>
      <Section title={SHEET_DEVICES_COPY.HEAD} />
      {problem !== null && <p className="gs-hint ls-devices-problem">{problem}</p>}
      <div className="ls-group">
        {rows.map((machine) => {
          const peer = desktops.find((d) => d.id === machine.id)
          const busy = remote?.busy.includes(machine.id) === true
          const peerProblem = remote?.problems[machine.id]
          return (
            <div key={machine.id} className="ls-row" data-device={machine.id}>
              <span className="ls-row-label">
                <i className="ls-dot" data-online={machine.online} aria-hidden="true" /> {machine.name}
                {machine.current && <small> · {SHEET_DEVICES_COPY.THIS}</small>}
              </span>
              {peer !== undefined && peer.providerId !== null ? (
                <button type="button" className="gs-ghost ls-small-btn" disabled={busy} onClick={() => onStop(machine.id)}>
                  {SHEET_DEVICES_COPY.STOP}
                </button>
              ) : peer !== undefined && !machine.current ? (
                <button type="button" className="gs-ghost ls-small-btn" disabled={busy || !machine.online} onClick={() => onUse(machine.id, machine.name)}>
                  {busy ? SHEET_DEVICES_COPY.CONNECTING : SHEET_DEVICES_COPY.USE}
                </button>
              ) : null}
              <p className="gs-hint ls-wide">
                {sheetDeviceCaption(machine, nameOf)} · {machine.online ? SHEET_DEVICES_COPY.ONLINE : SHEET_DEVICES_COPY.OFFLINE}
                {peer !== undefined && peer.providerId !== null && <> · {SHEET_DEVICES_COPY.USING(peer.providerId)}</>}
              </p>
              {peerProblem !== undefined && (
                <p className="cr-routing-bad ls-wide" role="alert">
                  {peerProblem}
                </p>
              )}
            </div>
          )
        })}
        {onNew && (
          <div className="ls-row" data-row="new-device">
            <span className="ls-row-label">{SHEET_DEVICES_COPY.ADD}</span>
            <button type="button" className="gs-ghost ls-small-btn" onClick={onNew} aria-label={SHEET_DEVICES_COPY.ADD}>
              ＋
            </button>
            <p className="gs-hint ls-wide">{SHEET_DEVICES_COPY.ADD_NOTE}</p>
          </div>
        )}
      </div>
    </section>
  )
}

/** This machine's own store, read once and then again on every switch the sheet makes. */
function useRemoteState(store: MagpieRemoteStore | null): MagpieRemoteState | null {
  const noSubscribe = (): (() => void) => () => undefined
  const noState = (): null => null
  const state = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? noState, store?.getSnapshot ?? noState)
  useEffect(() => {
    void store?.read()
  }, [store])
  return state
}

/** The Devices section as Launch settings draws it. Null where the bridge cannot list the account's computers. */
export function SheetDevices(): React.JSX.Element | null {
  // Rendered where there is no window (a server render, a test): nothing to read from.
  if (typeof window === 'undefined') return null
  const bridge: Partial<CookrewApi> = cookrew()
  const [machines, setMachines] = useState<readonly AccountMachine[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const store = typeof bridge.magpieRemoteList === 'function' ? magpieRemoteStoreFor(bridge) : null
  const remote = useRemoteState(store)
  const creation = useDesktopDeviceCreation()
  useEffect(() => {
    const ask = bridge.zoomFleetMachines
    if (!ask) {
      setMachines([])
      setProblem(SHEET_DEVICES_COPY.NOT_READ)
      return undefined
    }
    let alive = true
    void ask().then(
      (answer) => {
        if (!alive) return
        setMachines(answer.ok ? answer.machines : [])
        setProblem(answer.ok ? null : (REFUSAL[answer.reason] ?? SHEET_DEVICES_COPY.FAILED))
      },
      () => {
        if (!alive) return
        setMachines([])
        setProblem(SHEET_DEVICES_COPY.FAILED)
      }
    )
    return () => {
      alive = false
    }
  }, [bridge])
  // The list is on its way: the rest of the sheet needs no placeholder for it.
  if (machines === null && problem === null) return null
  return (
    <SheetDevicesView
      machines={machines ?? []}
      problem={problem}
      remote={remote}
      onUse={(id, name) => void store?.connect(id, name)}
      onStop={(id) => void store?.disconnect(id)}
      onNew={creation?.open}
    />
  )
}
