import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CrIcon } from '../icons'
import type { ConsoleParts } from './console-wiring'
import { pairingBanner, type ConsoleMachine } from './console-devices'
import type { ConsoleView } from './console-navigator'
import type { GateState } from './console-gate'
import { DevicesCanvas, type CanvasMachine, type CanvasPromptPlace } from '../zoom/DevicesCanvas'
import { deviceCaption } from '../zoom/machine-view'
import { setMachineCaller } from '../zoom/machine-caller'
import { relayMachines } from '../relay-machine-call'
import '../header.css'
import type { MachineView } from '../zoom/zoom-model'
import type { ConsolePush } from './console-push'
import { PushMenuItem } from './ConsolePushItem'
import { PairAction, PairLink } from './PairAction'

/**
 * THE ACCOUNT'S MACHINES. Each is drawn as a machine: a frame, a screen, its
 * name under it. Before the gate the screens are blank: a name, a platform
 * and whether it is online are all the page knows. Past it each screen lights
 * with that machine's own workspaces, and a machine that cannot be read says
 * the one thing to do instead.
 *
 * Every machine is drawn and worked as the desktop draws and works its own
 * (owner, 2026-11-28): the same words under its name, its gauges, and a face
 * that pops its agent's card (DevicesCanvas.tsx).
 */

/** A machine with nothing read from it: its frame, blank, with the one thing to do on its screen. */
const blankView = (machine: ConsoleMachine): MachineView => ({
  id: machine.id,
  name: machine.name,
  local: false,
  online: machine.online,
  detail: 'listed',
  os: machine.os,
  // A sandbox stays one with its screen blank: its caption still says sandbox (machine-view.ts · deviceCaption).
  ...(machine.sandboxOn ? { sandboxOn: machine.sandboxOn } : {}),
  ...(machine.sandboxCloud ? { sandboxCloud: machine.sandboxCloud } : {}),
  workspaces: [],
  marks: [],
  agents: null,
  waiting: null
})

/** Under its name, as under the desktop's own (machine-view.ts · deviceCaption): what it holds once read, else its platform and line. */
const captionOf = (machine: ConsoleMachine, read: boolean): string =>
  deviceCaption({ workspaces: machine.workspaces.length, agents: machine.counts?.agents ?? null, online: machine.online, os: machine.os, sandboxOn: machine.sandboxOn ?? null, sandboxCloud: machine.sandboxCloud ?? null }, read && machine.counts !== null)

/** Can it be gone into from here: a locked one can (its door sends the person to sign in again), one offline, outdated or blocked cannot. */
const openable = (machine: ConsoleMachine): boolean => machine.standing === 'locked' || machine.standing === 'reading' || machine.standing === 'live'

/**
 * Its screen: lit with its own tiles only when it is read (`live`); else the
 * one thing to do. Nothing of a machine is drawn before the gate opens.
 */
const sayOf = (machine: ConsoleMachine): string | null => machine.say ?? (machine.standing === 'live' ? null : machine.standing === 'locked' ? 'Sign in at auth.cookrew.dev to see inside.' : '…')

/** One machine on the canvas, as this page knows it. */
export function canvasMachineOf(machine: ConsoleMachine): CanvasMachine {
  const say = sayOf(machine)
  return {
    view: say === null && machine.view ? machine.view : blankView(machine),
    say,
    caption: captionOf(machine, say === null),
    standing: machine.standing,
    openable: openable(machine)
  }
}

const ConsoleDeviceCanvas = lazy(() => import('./ConsoleDeviceCanvas'))
// The bar's search and ⋯, as the desktop's (ConsoleHeaderTools.tsx): one chunk, a moment after the bar.
const ConsoleSearch = lazy(() => import('./ConsoleHeaderTools').then((m) => ({ default: m.ConsoleSearch })))
const ConsoleMore = lazy(() => import('./ConsoleHeaderTools').then((m) => ({ default: m.ConsoleMore })))
const SelectedSandbox = lazy(() => import('./SelectedSandbox'))
// The prompt's box under the bar, as the desktop's devices stop has it (ConsolePrompt.tsx): its own chunk.
const ConsolePrompt = lazy(() => import('./ConsolePrompt'))
const promptOf = (place: CanvasPromptPlace): React.ReactNode => (
  <Suspense fallback={null}>
    <ConsolePrompt {...place} />
  </Suspense>
)

// A machine's gauges under its name, as the desktop draws them: their own chunk, a moment after the frames.
const RelayGaugeLine = lazy(() => import('../zoom/RelayGaugeLine').then((m) => ({ default: m.RelayGaugeLine })))

/** A machine's gauges, asked of that machine through this page's relay (relay-machine-call.ts). */
const readGauges = async (machineId: string): Promise<unknown | null> => (await relayMachines()).gaugesOf(machineId)
const gaugeOf = (view: MachineView): React.ReactNode =>
  view.online ? (
    <Suspense fallback={null}>
      <RelayGaugeLine machineId={view.id} read={readGauges} />
    </Suspense>
  ) : null

/** "drej" → "DR", "ada lovelace" → "AL": the letters the app's avatar wears (account-store.ts · initialsOf). */
export function initialsOf(username: string): string {
  const words = username.trim().split(/[\s._-]+/).filter((w) => w.length > 0)
  if (words.length === 0) return '?'
  return (words.length > 1 ? `${words[0][0]}${words[1][0]}` : words[0].slice(0, 2)).toUpperCase()
}

/**
 * THE TOP BAR, THE APP'S OWN (owner 2026-11-12: the top bar the same before
 * the password and after, the logo at its front). The Co, the route (here,
 * the account's devices: no machine is entered), and on the right the
 * account's avatar, its menu the way to the account and out. Inside a machine
 * the app's own bar stands in the same place (Header.tsx), so stepping in or
 * out changes what it says, never what it is.
 */
/** What the bar's search and ⋯ work on: the account's machines, a way into one, and a read of them again. */
export interface TopBarTools {
  readonly machines: readonly ConsoleMachine[]
  readonly onEnter: (machine: string, workspace: string, side: 'agents' | 'items', agent?: string | null, item?: string | null) => void
  readonly onRefresh: () => void
}

/** The search box's place while its chunk is on its way: the same box, its words, nothing to press yet. */
const SearchHeld = (): React.JSX.Element => (
  <div className="cr-board-search" aria-hidden="true">
    <span className="cr-board-box">
      <CrIcon name="search" />
      <span className="cr-board-input cd-find-held">Search agents, browsers, notes…</span>
      <kbd className="cr-board-kbd">/</kbd>
    </span>
  </div>
)

export function TopBar({ username, accountHref, onSignOut, push, tools }: { username: string; accountHref: string; onSignOut: () => void; push?: ConsolePush; tools?: TopBarTools }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return undefined
    const away = (e: Event): void => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', away, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', away, true)
    }
  }, [open])
  return (
    <header className="cr-header cd-bar">
      <span className="cr-mark" role="img" aria-label="gulpill 咕噜皮" />
      <nav className="cr-route" aria-label="Route">
        <span className="cr-route-step cr-route-device">
          <span className="cr-route-here" aria-current="page">
            <CrIcon name="device" />
            <span className="cr-route-label">Devices</span>
          </span>
        </span>
      </nav>
      <div className="cr-fn cd-acct" role="toolbar" aria-label="Functions">
        {/* THE DESKTOP'S ORDER (native/app/header.go): the search, the account, ⋯ (owner 2026-12-05). */}
        {tools && (
          <Suspense fallback={<SearchHeld />}>
            <ConsoleSearch machines={tools.machines} onEnter={tools.onEnter} />
          </Suspense>
        )}
        <span className="cd-acct-one" ref={box}>
          {/* The app's avatar, in a finger's box: the console holds its own controls to 40px. */}
          <button type="button" className="cd-acct-btn" title={`@${username}`} aria-label={`Account @${username}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
            <span className="cr-acct-avatar cr-acct-claimed" aria-hidden="true">
              <span className="cr-acct-initials">{initialsOf(username)}</span>
            </span>
          </button>
          {open && (
            <div className="cd-acct-menu" role="menu" aria-label={`@${username}`}>
              <span className="cd-user">@{username}</span>
              <a className="cd-quiet" role="menuitem" href={accountHref}>
                Account &amp; security
              </a>
              {push && <PushMenuItem push={push} />}
              <button type="button" className="cd-quiet" role="menuitem" onClick={onSignOut}>
                Sign out
              </button>
            </div>
          )}
        </span>
        {tools && (
          <Suspense fallback={<span className="cr-more-btn cd-more-held" aria-hidden="true"><CrIcon name="more" /></span>}>
            <ConsoleMore machines={tools.machines} accountHref={accountHref} onRefresh={tools.onRefresh} />
          </Suspense>
        )}
      </div>
    </header>
  )
}

/**
 * NO PASS, AND THE PAGE STAYED (console-gate.ts): why, and the one way on, which is
 * auth.cookrew.dev. Nothing is proved on this page (owner 2026-12-04: one sign-in).
 * On its way there (`away`), a line that says so.
 */
function Gate({ gate, state, asked }: { gate: ConsoleParts['gate']; state: Extract<GateState, { status: 'closed' | 'away' }>; asked: string | null }): React.JSX.Element {
  const ways = useRef<HTMLDivElement>(null)
  // A machine pressed with no pass: the press is answered HERE, where the way in is (a guest found the
  // locked frames "dead", 2026-12-04). The way in is auth.cookrew.dev.
  useEffect(() => {
    if (asked !== null) ways.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [asked])
  if (state.status === 'away') {
    return (
      <section className="cd-gate" aria-label="Signing in again">
        <p role="status">Signing in again at auth.cookrew.dev…</p>
      </section>
    )
  }
  return (
    <section className="cd-gate" aria-label="Sign in again" data-asked={asked !== null || undefined}>
      {state.line && <p role="status">{state.line}</p>}
      {state.canSignIn && (
        <div className="cd-gate-ways" ref={ways}>
          <button type="button" className="cd-primary" disabled={state.busy} onClick={() => void gate.signIn()}>
            Sign in at auth.cookrew.dev
          </button>
        </div>
      )}
    </section>
  )
}

export function ConsoleDevicesView({ parts, view, notice, username }: { parts: ConsoleParts; view: Extract<ConsoleView, { kind: 'devices' | 'entering' }>; notice: string | null; username: string }): React.JSX.Element {
  const { devices, gate, runtime, config, push } = parts
  const list = useSyncExternalStore(devices.subscribe, devices.get, devices.get)
  const pairing = pairingBanner(list.machines)
  const gateState = useSyncExternalStore(gate.subscribe, gate.get, gate.get)
  // On screen: each readable machine is asked for its own summary, and asked again, until this is gone.
  useEffect(() => devices.watch(), [devices])
  // A popped card reads and answers its agent through the relay, keyed by its machine (machine-caller.ts).
  useEffect(() => {
    setMachineCaller(async (machineId, method, route, body) => (await relayMachines()).call(machineId, method, route, body))
    return () => setMachineCaller(null)
  }, [])
  const enter = useCallback((id: string, workspace: string | null, side: 'agents' | 'items', agent?: string | null, item?: string | null) => runtime.open(id, workspace, side, agent ?? null, item ?? null), [runtime])

  const wantsId = view.kind === 'devices' ? view.wants : null
  const selectedSandbox = view.kind === 'devices' ? view.selectedSandbox : undefined
  const openingId = view.kind === 'entering' ? view.machine : null
  // How many other accounts' sandboxes the canvas draws (read in its own chunk).
  const [sharedCount, setSharedCount] = useState(0)

  const canvas = { machines: list.machines.map(canvasMachineOf), openingId, gaugeOf, onEnter: enter, prompt: promptOf }

  return (
    <main className="cd-page cd-canvas-page">
      <TopBar
        username={username}
        accountHref={`${config.authOrigin}/account`}
        onSignOut={() => void runtime.signOut()}
        push={push}
        tools={{ machines: list.machines, onEnter: enter, onRefresh: devices.refresh }}
      />
      {notice && (
        <p className="cd-notice" role="status">
          <span>{notice}</span>
          <PairAction message={notice} />
          <button type="button" className="cd-quiet" onClick={() => runtime.dismissNotice()} aria-label="Dismiss">
            ×
          </button>
        </p>
      )}
      {(gateState.status === 'closed' || gateState.status === 'away') && <Gate gate={gate} state={gateState} asked={wantsId} />}
      {/* A machine that takes only sealed connections, not paired with yet: the way that opens it is pairing. */}
      {!notice && pairing !== null && (
        <p className="cd-notice" role="status">
          <span>{pairing}</span>
          <PairLink />
        </p>
      )}
      {list.error && (
        <p className="cd-line" role="status">
          {list.error}
        </p>
      )}
      {/* A member of another account's Room has its frame on the canvas: that is not "no machines" (irisyuan, 2026-12-05). */}
      {list.status === 'ready' && list.machines.length === 0 && selectedSandbox === undefined && sharedCount === 0 && (
        <p className="cd-empty">No machines yet. Install gulpill on a computer and sign in to this account there.</p>
      )}
      <div className="cd-canvas">
        {/* The stand-in draws no prompt: its box would mount twice, and lose what was typed as the canvas lands. */}
        <Suspense fallback={<DevicesCanvas {...canvas} prompt={undefined} />}>
          <ConsoleDeviceCanvas key={username} {...canvas} parts={parts} username={username} selectedSandbox={selectedSandbox ?? null} onSharedCount={setSharedCount} />
        </Suspense>
        {/* A shared sandbox selected is its Room, opened over the canvas as the desktop opens it (SelectedSandbox.tsx). */}
        {selectedSandbox && (
          <Suspense fallback={null}>
            <SelectedSandbox key={`${username}:${selectedSandbox}`} parts={parts} deviceId={selectedSandbox} username={username} />
          </Suspense>
        )}
        {openingId !== null && (
          <p className="cd-opening" role="status">
            Opening {list.machines.find((machine) => machine.id === openingId)?.name ?? 'your machine'}…
          </p>
        )}
      </div>
    </main>
  )
}
