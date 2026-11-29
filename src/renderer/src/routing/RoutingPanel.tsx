import type { SetupRunning } from './setup-line-state'
import { useEffect, useState } from 'react'
import { ROUTE_HTTP_SCHEMA_VERSION, type HarnessRow, type RouteState } from '../../../shared/route'
import { SETUP_LINE_COPY } from '../../../shared/first-run-copy'
import { ROUTING_COPY } from '../../../shared/route-view'
import { Accounts, Harnesses, LiveRoutes, LoopbackRemotes, PlainRemotes, RemoteRisks, Rented, SignInLink, StatusLine, type RunLine } from './RoutingSections'
import { SetupScreen } from './SetupScreen'
import { AgentsSheet } from './AgentsSheet'
import { CloudModelsRow } from './CloudModelsRow'
import { magpieSheet } from './magpie-sheet-store'
import { cookrew } from '../api'
import { ROUTE_UPDATE_REQUIRED } from './route-state-order'
import './routing-panel.css'

/**
 * R1 · THE ROUTING PANEL — Magpie's Agents and Providers pages, inside Cookrew.
 *
 * One sheet over the stage with one status line, three sections and one row,
 * read from the gateway (`cookrew().routeState()`, pushed by `onRoute`).
 * Writes are never a Cookrew form: every button types one command line into
 * the Setup terminal card, whose live screen is folded under the sections,
 * and the status line re-reads by itself when the line has run. There is no
 * connect button — the plugin writes the file, or the probe finds the port.
 *
 * A menu entry in the header, and nothing more: Magpie is optional, so this
 * never opens by itself (round 2: it covered the first run, in red).
 */

export interface RoutingPanelProps {
  open: boolean
  onClose: () => void
  state: RouteState | null
  /** False on a bridge without the route methods. */
  available: boolean
  /** A future route schema was rejected before reaching consumers. */
  incompatible?: boolean
  /** Type one line into the Setup card (use-setup-terminal). */
  onRun: RunLine
  /** The Setup card, once it exists — its screen is shown under the sections. */
  setupTerminalId: string | null
  /** Bumped when the screen should take focus (a key line was typed). */
  focusTick: number
  /** The Setup line still running, so its button says so and cannot be pressed twice. */
  running?: SetupRunning | null
  /** A press found the Setup pane taken: `error` says so, and Stop clears it. */
  stuck?: boolean
  onStop?: () => void
  onSetDefault: (model: string | null) => void
  onSetSharedMcp?: (on: boolean) => void
  /** Why the last default pick or Setup line did nothing; one line under the status. */
  error?: string | null
  onAddToDock?: (harness: HarnessRow) => void
  /** Card names for the live rows. */
  names: ReadonlyMap<string, string>
  onZoom?: (terminalId: string) => void
  /** The person's own endpoint: where it is changed once the first run is over. */
  access?: React.ReactNode
  /** Connect an AI account (first-run/AccountWays.tsx), drawn first while nothing is connected. */
  guide?: React.ReactNode
  /** Share this computer's Magpie with the owner's other devices (ShareDevices.tsx). */
  share?: React.ReactNode
}

export function RoutingPanel(props: RoutingPanelProps): React.JSX.Element | null {
  const { open, onClose, state, available, onRun, setupTerminalId, focusTick, onSetDefault, onSetSharedMcp, error, onAddToDock, names, onZoom, running = null, stuck = false, onStop } = props
  const [setupOpen, setSetupOpen] = useState(true)
  const [agentsOpen, setAgentsOpen] = useState(false)
  // Magpie's page in the app's sheet: on the desktop, where main can sign it in (MagpieSheet.tsx).
  // Read after mount, never during a render (the panel also renders where no bridge exists).
  const [magpieSheetHere, setMagpieSheetHere] = useState(false)
  useEffect(() => setMagpieSheetHere(typeof cookrew().magpieSheetOpen === 'function'), [])
  const rowsOf = new Map((state?.harnesses ?? []).map((row) => [row.id, row] as const))
  // A key line was typed: the fold opens so the paste has somewhere to land.
  useEffect(() => {
    if (focusTick > 0) setSetupOpen(true)
  }, [focusTick])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="cr-routing" role="dialog" aria-modal="true" aria-label={ROUTING_COPY.title} onClick={onClose}>
      {agentsOpen && <AgentsSheet onClose={() => setAgentsOpen(false)} onRun={onRun} onAddToDock={onAddToDock} rowsOf={rowsOf} />}
      <div className="cr-routing-panel" onClick={(e) => e.stopPropagation()}>
        <div className="cr-routing-title">
          ⇄ {ROUTING_COPY.title}
          <span className="sp" />
          <button type="button" className="cr-routing-btn" onClick={() => setAgentsOpen(true)} title="Every agent this app can run, and how to keep it">
            Agents
          </button>
          {magpieSheetHere && (
            <button type="button" className="cr-routing-btn" data-item="magpie-sheet" onClick={() => magpieSheet.show()} title="Magpie's own settings: accounts, keys, routing groups, Magpie remote">
              Magpie
            </button>
          )}
          <button type="button" className="cr-routing-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {props.incompatible ? (
          <div className="cr-routing-bad" role="alert">{ROUTE_UPDATE_REQUIRED}</div>
        ) : !available || state === null ? (
          <div className="cr-routing-empty">
            <b>{available ? 'READING THE GATEWAY…' : 'NOT ON THIS BRIDGE'}</b>
            {available ? 'one moment' : 'this desktop does not answer for routing yet — update it'}
          </div>
        ) : state.schemaVersion !== undefined && state.schemaVersion > ROUTE_HTTP_SCHEMA_VERSION ? (
          <div className="cr-routing-bad" role="alert">{ROUTE_UPDATE_REQUIRED}</div>
        ) : (
          <>
            <StatusLine state={state} onRun={onRun} running={running} />
            {state.withheld?.endpointInventory && <div className="cr-routing-bad" role="alert">Routing details are hidden on this device because the host configuration could not be read.</div>}
            {state.withheld?.providerData && <div className="cr-routing-bad" role="alert">Provider details and model choices are hidden on this device because their source cannot be verified.</div>}
            <SignInLink running={running} />
            {(running !== null || stuck) && onStop && (
              <div className="cr-routing-stop" role="status">
                {running?.asking === 'password' && <span>{SETUP_LINE_COPY.PASSWORD}</span>}
                <span className="sp" />
                <button type="button" className="cr-routing-btn" onClick={onStop}>
                  {SETUP_LINE_COPY.STOP}
                </button>
              </div>
            )}
            {error && (
              <div className="cr-routing-bad" role="alert">
                {error}
              </div>
            )}
            <LoopbackRemotes rows={state.loopbackRemotes} onRun={onRun} />
            <PlainRemotes rows={state.plainRemotes} />
            <RemoteRisks risks={state.remoteRisks} />
            {props.guide}
            {/* Cookrew Cloud's models, an option (CloudModelsRow.tsx); the guide above carries it in one line while it is drawn. */}
            {!props.guide && <CloudModelsRow />}
            <Harnesses rows={state.harnesses} onRun={onRun} onAddToDock={onAddToDock} running={running} />
            <Accounts state={state} onRun={onRun} onSetDefault={onSetDefault} onSetSharedMcp={onSetSharedMcp} running={running} />
            {props.share}
            <LiveRoutes state={state} names={names} onZoom={onZoom} />
            <Rented state={state} />
          </>
        )}
        {props.access}
        <details className="cr-routing-fold cr-routing-setup" open={setupOpen} onToggle={(e) => setSetupOpen((e.target as HTMLDetailsElement).open)}>
          <summary>▾ Setup terminal · every button above lands on one line here · the phone drives the same PTY</summary>
          <div>
            {setupTerminalId === null ? (
              <div className="cr-routing-hint">the Setup card appears on the canvas the first time a button needs it</div>
            ) : (
              <SetupScreen terminalId={setupTerminalId} focusTick={focusTick} prompting={running?.asking === 'password'} />
            )}
          </div>
        </details>
      </div>
    </div>
  )
}

/** The header entry: a chip with the gateway's lamp, same weight as the workspace chip. */
export function RoutingEntry({ status, onOpen }: { status: RouteState['status'] | null; onOpen: () => void }): React.JSX.Element {
  const title =
    status === 'online' ? 'Routing — Magpie is on; models, accounts, live routes' : status === 'offline' ? 'Routing — Magpie is offline' : 'Routing — install Magpie to route models'
  return (
    <button type="button" className={`cr-routing-entry${status ? ` ${status}` : ''}`} onClick={onOpen} title={title} aria-haspopup="dialog">
      <span className="cr-routing-lamp" />
      <span className="word">Routing</span>
    </button>
  )
}
