import { GulpillWelcomeMark } from '../CrLogoMark'
import { Component, Suspense, lazy, useEffect, useState, useSyncExternalStore } from 'react'
import type { ConsoleParts } from './console-wiring'
import { ConsoleDevicesView } from './ConsoleDevicesView'
import { roomCanvasPlace, roomCanvasShown, useRoomCanvas } from './room-canvas'
import './console.css'

/**
 * THE CONSOLE'S ONE PAGE. What it shows is decided elsewhere
 * (console-navigator.ts); this draws it: the way in, the account's machines
 * with the gate over them, or one machine. A machine is the whole app, as a
 * phone has always seen it, and is a chunk of its own: the machines level
 * loads and paints without it.
 */

// Asked for when the page knows it will be wanted (signed in), not when a machine is first opened.
const loadMachine = (): Promise<typeof import('./ConsoleMachine')> => import('./ConsoleMachine')
const ConsoleMachine = lazy(loadMachine)
// A room's invite link (ConsoleInvite.tsx): its own chunk, asked for only on /invite.
const ConsoleInvite = lazy(() => import('./ConsoleInvite'))
// Another account's sandbox this account is a member of, drawn by the same app (room-canvas.ts): a chunk of its own.
const ConsoleRoomApp = lazy(() => import('./ConsoleRoomApp'))

/**
 * The machine level is a chunk fetched when it is wanted. One that will not come (the network,
 * or a build replaced since this page loaded) must not take the whole page down with it: it is
 * said, with the one thing to do.
 */
class ChunkBoundary extends Component<{ onBack: () => void; say?: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  render(): React.ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <main className="cd-page">
        <p className="cd-line" role="alert">
          {this.props.say ?? 'This machine’s view could not be loaded.'} gulpill may have been updated since this page was opened.
        </p>
        <p className="cd-gate-ways">
          <button type="button" className="cd-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
          <button type="button" className="cd-quiet" onClick={this.props.onBack}>
            Back to your machines
          </button>
        </p>
      </main>
    )
  }
}

export function ConsoleShell({ parts }: { parts: ConsoleParts }): React.JSX.Element | null {
  const { runtime, session } = parts
  const state = useSyncExternalStore(runtime.subscribe, runtime.get, runtime.get)
  const who = useSyncExternalStore(session.subscribe, session.get, session.get)
  const roomCanvas = useRoomCanvas()
  // The room is drawn for as long as the address selects its sandbox: anywhere else, it is closed.
  const selected = state.view.kind === 'devices' ? state.view.selectedSandbox : undefined
  useEffect(() => {
    if (roomCanvas !== null && !roomCanvasShown(roomCanvas, selected)) roomCanvasPlace.close(roomCanvas.deviceId)
  }, [roomCanvas, selected])

  useEffect(() => {
    if (who.status === 'signed-in' && state.view.kind !== 'invite') void loadMachine().catch(() => undefined)
  }, [who.status, state.view.kind])

  const { view } = state
  // Finding out who is signed in: the page is there, and says nothing it does not know yet.
  if (view.kind === 'starting') {
    return (
      <main className="cd-page cd-signin" aria-busy="true">
        <h1 className="cd-mark"><GulpillWelcomeMark /></h1>
      </main>
    )
  }
  if (view.kind === 'sign-in') return <SignIn parts={parts} notice={state.notice} />
  if (view.kind === 'invite') {
    return (
      <ChunkBoundary onBack={() => runtime.leave()} say="This invite page could not be loaded.">
        <Suspense
          fallback={
            <main className="cd-page cd-signin" aria-busy="true">
              <h1 className="cd-mark"><GulpillWelcomeMark /></h1>
            </main>
          }
        >
          <ConsoleInvite parts={parts} notice={state.notice} />
        </Suspense>
      </ChunkBoundary>
    )
  }
  if (view.kind === 'machine') {
    return (
      <ChunkBoundary key={view.machine} onBack={() => runtime.leave()}>
        <Suspense fallback={<p className="cd-opening" role="status">Opening…</p>}>
          <ConsoleMachine machine={view.machine} parts={parts} />
        </Suspense>
      </ChunkBoundary>
    )
  }
  // A selected shared sandbox whose canvas answers its member: the room, as the owner's app draws it.
  if (view.kind === 'devices' && roomCanvas !== null && roomCanvasShown(roomCanvas, view.selectedSandbox)) {
    return (
      <ChunkBoundary key={`room:${roomCanvas.deviceId}`} onBack={() => runtime.leave()} say="This Room’s view could not be loaded.">
        <Suspense fallback={<p className="cd-opening" role="status">Opening the Room…</p>}>
          <ConsoleRoomApp parts={parts} row={roomCanvas} />
        </Suspense>
      </ChunkBoundary>
    )
  }
  return <ConsoleDevicesView parts={parts} view={view} notice={state.notice} username={who.status === 'signed-in' ? who.username : ''} />
}

function SignIn({ parts, notice }: { parts: ConsoleParts; notice: string | null }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [line, setLine] = useState<string | null>(null)
  const go = async (): Promise<void> => {
    setBusy(true)
    setLine(null)
    const started = await parts.runtime.signIn().catch(() => ({ ok: false as const, message: 'Sign-in could not start. Try again in a moment.' }))
    // Started, the browser is on its way to the sign-in page: the button stays as it is.
    if (!started.ok) {
      setLine(started.message)
      setBusy(false)
    }
  }
  return (
    <main className="cd-page cd-signin">
      <h1 className="cd-mark"><GulpillWelcomeMark /></h1>
      <p className="cd-lead">A workspace for people and AI agents to make ideas real.</p>
      <button type="button" className="cd-primary" disabled={busy} onClick={() => void go()}>
        Sign in
      </button>
      {(line ?? notice) && (
        <p className="cd-line" role="status">
          {line ?? notice}
        </p>
      )}
    </main>
  )
}
