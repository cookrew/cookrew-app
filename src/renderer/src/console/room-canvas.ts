import { useSyncExternalStore } from 'react'
import type { MemberRoomRow } from '../../../shared/room-chat'
import type { ConsoleRoute } from './console-route'
import type { ConsoleRoomApi } from './console-room-api'
import type { ZoomSyncDeps } from './zoom-sync'

/**
 * A ROOM DRAWN BY THE OWNER'S OWN APP, ON THE CONSOLE (owner 2026-12-10: the
 * member sees the room's Agents view, full view and Artifacts exactly as the
 * owner does; room-scope.ts says how its requests go).
 *
 * The room opens this way only once its sandbox has answered one read of the
 * canvas (GET api/workspace on the guest line): an older relay or sandbox
 * refuses a member those routes, and then the member's page
 * (room-chat/MemberRoomView.tsx) stays, asked again a minute later. While a
 * room is open here the console draws it in place of the Devices level
 * (ConsoleShell.tsx); its Devices step, or the room turning the member away,
 * closes it.
 */

/** How long a room whose canvas was refused keeps the member's page before it is asked again. */
export const ROOM_CANVAS_RETRY_MS = 60_000

/** Does the room's sandbox answer its member the canvas? A 200 to one read of it, nothing else. */
export async function probeRoomCanvas(api: Pick<ConsoleRoomApi, 'guestFetch'>, row: Pick<MemberRoomRow, 'owner' | 'deviceId'>): Promise<boolean> {
  try {
    const response = await api.guestFetch({ owner: row.owner, deviceId: row.deviceId }, 'GET', 'api/workspace')
    // Only its status is read: the canvas itself is the app's to read when it opens.
    void response?.body?.cancel().catch(() => undefined)
    return response?.status === 200
  } catch {
    return false
  }
}

let open: MemberRoomRow | null = null
/** Rooms that just turned the member away, by device id: not opened again on their own until then. */
let heldUntil = new Map<string, number>()
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const listener of listeners) listener()
}

export const roomCanvasPlace = {
  get: (): MemberRoomRow | null => open,
  open(row: MemberRoomRow): void {
    open = row
    emit()
  },
  /** `hold`: the room turned the member away; it is not opened again on its own for a while. */
  close(deviceId: string, options: { readonly hold?: boolean; readonly now?: number } = {}): void {
    const id = deviceId.toLowerCase()
    if (options.hold === true) heldUntil = new Map([...heldUntil, [id, (options.now ?? Date.now()) + ROOM_CANVAS_RETRY_MS]])
    if (open === null || open.deviceId.toLowerCase() !== id) return
    open = null
    emit()
  },
  /** Was this room's canvas refused a moment ago? */
  held(deviceId: string, now: number = Date.now()): boolean {
    return (heldUntil.get(deviceId.toLowerCase()) ?? 0) > now
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
}

export const useRoomCanvas = (): MemberRoomRow | null => useSyncExternalStore(roomCanvasPlace.subscribe, roomCanvasPlace.get, roomCanvasPlace.get)

/** Is this the room the console's address has selected (Devices, `?sandbox=<id>`)? */
export const roomCanvasShown = (row: MemberRoomRow | null, selected: string | undefined): boolean =>
  row !== null && selected !== undefined && row.deviceId.toLowerCase() === selected.toLowerCase()

/**
 * The room's zoom kept in memory, not in the address (as the desktop's guest
 * window keeps another machine's, guest/guest-steps.ts): the address stays on
 * the selected sandbox. It opens on the room's workspace's Agents view; a step
 * out of the sandbox (its Devices stop, or another machine) is leaving it.
 */
export function roomRouter(row: Pick<MemberRoomRow, 'deviceId' | 'workspace'>, leave: () => void): ZoomSyncDeps['router'] {
  const machine = row.deviceId.toLowerCase()
  let route: ConsoleRoute = { kind: 'machine', machine, workspace: row.workspace, agent: null, side: 'agents' }
  return {
    get: () => route,
    go: (next) => {
      if (next.kind !== 'machine' || next.machine !== machine) return leave()
      route = next
    }
  }
}

/** Test seam. */
export function resetRoomCanvasForTests(): void {
  open = null
  heldUntil = new Map()
  listeners.clear()
}
