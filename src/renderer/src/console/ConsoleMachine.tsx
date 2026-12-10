import { useEffect, useState } from 'react'
import App from '../App'
import { cookrew } from '../api'
import { authStore } from '../auth-gate'
import { startMachineSession } from '../machine-session'
import { zoomStore } from '../zoom/zoom-store'
import { setMachineOpener } from '../zoom/machine-opener'
import type { ConsoleParts } from './console-wiring'
import { consoleLanding } from './console-push'
import { applyRouteToZoom, followZoom, type ZoomSyncDeps } from './zoom-sync'
import { workspaceWatch } from './workspace-watch'
import { enterMachine, machineScope } from '../machine-scope'
import { enterRoomScope, leaveRoomScope } from '../room-scope'
import type { MemberRoomRow } from '../../../shared/room-chat'
import { consoleRoomOf } from './console-room-wiring'
import { roomCanvasPlace, roomRouter } from './room-canvas'

/**
 * ONE MACHINE, ON THE CONSOLE: the whole app, exactly as a phone has always
 * seen its Mac, for the machine now in scope. Its own chunk, with everything
 * the app is (the Devices level paints without it).
 *
 * What the console adds around it: the address and the zoom are kept in step
 * (zoom-sync.ts), and a machine that stops taking this browser's key is
 * handed back to the console, which asks its door again (console-runtime.ts).
 *
 * WHAT RUNS FOR THE MACHINE IN SCOPE STARTS WITH THIS CHUNK (machine-session.ts):
 * the search for a nearer way to it than the relay. Imported here and not by
 * the console's entry, so the Devices level loads without it. The module
 * restarts itself at every change of machine from then on and stops when one
 * is left; the one call below is for a machine entered BEFORE this chunk
 * arrived (a cold link straight into a machine), which nobody was listening
 * for. With no machine in scope it starts nothing.
 */
startMachineSession()

/**
 * ONE MACHINE, ON THE CONSOLE — or, with `room`, another account's sandbox this
 * account is a member of (owner 2026-12-10: the room as the owner's app draws
 * it). A room is the same app over the same machine scope; what differs is how
 * its requests leave (room-scope.ts: the guest line, never a machine key) and
 * that its address stays on the selected sandbox (room-canvas.ts).
 */
export default function ConsoleMachine({ machine, parts, room }: { machine: string; parts: ConsoleParts; room?: MemberRoomRow }): React.JSX.Element {
  // Before the app's first render: the room's line, then the scope, so the very first request goes the member's
  // way; and the view starts on the level the address names.
  const [sync] = useState(() => {
    const key = room?.deviceId.toLowerCase() ?? ''
    if (room) {
      enterRoomScope({
        deviceId: key,
        owner: room.owner,
        fetch: (method, route, init) => consoleRoomOf(parts).api.guestFetch({ owner: room.owner, deviceId: room.deviceId }, method, route, init),
        say: (words) => consoleRoomOf(parts).api.chatSend?.(room.deviceId, words) ?? Promise.resolve({ ok: false as const, error: 'offline' as const }),
        refused: () => roomCanvasPlace.close(key, { hold: true })
      })
      enterMachine(key)
    }
    const workspace = workspaceWatch()
    const deps: ZoomSyncDeps = { machine, router: room ? roomRouter(room, () => parts.runtime.leave()) : parts.router, zoom: zoomStore, workspace }
    applyRouteToZoom(deps)
    return { deps, workspace, key }
  })

  useEffect(() => {
    if (sync.key === '') return
    return () => {
      // Let go only of the sandbox this view entered: another machine may be in scope already.
      if (roomScopeOf(sync.key)) enterMachine(null)
      leaveRoomScope(sync.key)
    }
  }, [sync.key])

  useEffect(() => {
    const offWorkspace = sync.workspace.start()
    const offZoom = followZoom(sync.deps)
    return () => {
      offZoom()
      offWorkspace()
    }
  }, [sync])

  // A notification pressed while this machine is drawn: its workspace, then its agent's or artifact's full view.
  useEffect(
    () =>
      consoleLanding.listen((route) => {
        if (route.kind !== 'machine' || route.machine !== machine) return
        const ws = route.workspace
        const switched = ws !== null && ws !== sync.workspace.current() ? cookrew().switchWorkspace(ws) : Promise.resolve()
        void switched.catch(() => undefined).then(() => applyRouteToZoom(sync.deps, route))
      }),
    [machine, sync]
  )

  useEffect(() => {
    // A room holds no machine key: its refusals are the room's own (room-scope.ts turns a spent pass into a 403).
    if (sync.key !== '') return
    const store = authStore()
    const refused = (blocked: { scope: string } | null): void => {
      if (blocked !== null && blocked.scope !== 'read-only') parts.runtime.keyRefused(machine)
    }
    refused(store.blocked())
    return store.subscribe(refused)
  }, [machine, parts.runtime])

  // Another machine opened from inside this one (a face on the bar): the console's own address for it.
  useEffect(() => {
    setMachineOpener(({ machine: other, entry }) =>
      parts.router.go({
        kind: 'machine',
        machine: other.id,
        workspace: entry.workspace ?? null,
        agent: entry.workspace ? (entry.agent ?? null) : null,
        side: entry.side ?? (entry.item ? 'items' : 'agents'),
        // An agent pressed twice opens in full there, as on every machine (owner 2026-11-28).
        ...(entry.workspace && entry.agent && entry.full ? { full: true } : {})
      })
    )
    return () => setMachineOpener(null)
  }, [parts.router])

  return <App />
}

/** Is this sandbox still the machine in scope (a room lets go only of its own)? */
function roomScopeOf(key: string): boolean {
  return machineScope().machineId === key
}
