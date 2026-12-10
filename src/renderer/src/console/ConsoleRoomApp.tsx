import { useEffect, useState } from 'react'
import App from '../App'
import type { MemberRoomRow } from '../../../shared/room-chat'
import { enterMachine, machineScope } from '../machine-scope'
import { enterRoomScope, leaveRoomScope } from '../room-scope'
import { zoomStore } from '../zoom/zoom-store'
import { setMachineOpener } from '../zoom/machine-opener'
import { consoleRoomOf } from './console-room-wiring'
import type { ConsoleParts } from './console-wiring'
import { roomCanvasPlace, roomRouter } from './room-canvas'
import { applyRouteToZoom, followZoom } from './zoom-sync'
import { workspaceWatch } from './workspace-watch'

/**
 * A ROOM, AS ITS MEMBER SEES IT ON THE CONSOLE: the whole app, exactly as
 * ConsoleMachine.tsx draws one of the account's machines, for another
 * account's sandbox this account is a member of (room-canvas.ts says when).
 *
 * The sandbox is put in scope like a machine, but as a ROOM first
 * (room-scope.ts): every request to it goes on this page's member line with
 * the guest pass and a fresh proof, and no key of the machine is asked for,
 * held or made up. The runtime never entered it (console-runtime.ts keeps the
 * address on the selected sandbox), so this view lets it go itself, and only
 * if it is still the machine in scope.
 *
 * What the member may do here: everything the app shows, read; the box and a
 * card's reply ask the room's agent through the room (prompt/member-ask.ts);
 * nothing is typed into a terminal. Its Devices step leaves the room; the room
 * turning the member away hands back to the member's page (SelectedSandbox.tsx).
 */
export default function ConsoleRoomApp({ parts, row }: { parts: ConsoleParts; row: MemberRoomRow }): React.JSX.Element {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const { api } = consoleRoomOf(parts)
    const key = { owner: row.owner, deviceId: row.deviceId }
    const machine = row.deviceId.toLowerCase()
    const leave = (): void => parts.runtime.leave()
    // The room first, so the first request made on the change of scope already goes the member's way.
    enterRoomScope({
      deviceId: machine,
      owner: row.owner,
      fetch: (method, route, init) => api.guestFetch(key, method, route, init),
      say: (words) => api.chatSend?.(row.deviceId, words) ?? Promise.resolve({ ok: false as const, error: 'offline' as const }),
      refused: () => roomCanvasPlace.close(machine, { hold: true })
    })
    enterMachine(machine)
    const workspace = workspaceWatch()
    const deps = { machine, router: roomRouter(row, leave), zoom: zoomStore, workspace }
    applyRouteToZoom(deps)
    const offWorkspace = workspace.start()
    const offZoom = followZoom(deps)
    // Another machine opened from inside the room (a face on the bar): the console's own way to it.
    setMachineOpener(({ machine: other, entry }) =>
      parts.runtime.open(other.id, entry.workspace ?? null, entry.side ?? (entry.item ? 'items' : 'agents'), entry.agent ?? null, entry.item ?? null)
    )
    setReady(true)
    return () => {
      setMachineOpener(null)
      offZoom()
      offWorkspace()
      // Let go only of the sandbox this view entered: another machine may be in scope already.
      if (machineScope().machineId === machine) enterMachine(null)
      leaveRoomScope(machine)
    }
  }, [parts, row])

  if (!ready) {
    return (
      <p className="cd-opening" role="status">
        Opening the Room…
      </p>
    )
  }
  return <App />
}
