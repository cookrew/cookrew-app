import { useEffect, useState } from 'react'
import type { MemberRoomRow } from '../../../shared/room-chat'
import { MemberRoomView, type MemberRoomSource } from '../room-chat/MemberRoomView'
import { memberRoomPlace } from '../room-chat/member-room-place'
import { sameAccount } from '../zoom/shared-sandbox'
import { consoleRoomOf } from './console-room-wiring'
import type { ConsoleParts } from './console-wiring'
import { ROOM_CANVAS_RETRY_MS, probeRoomCanvas, roomCanvasPlace } from './room-canvas'

/**
 * A SHARED SANDBOX, SELECTED ON THE CONSOLE, IS ITS ROOM (owner 2026-12-05: "the
 * member on the console and on the desktop have the same experience"). Its frame
 * pressed on the canvas, an invite accepted, or `?sandbox=<id>` reloaded: the
 * Room this account is a member of on it opens here as the desktop opens it
 * (room-chat/MemberRoomView.tsx): the agent's CHAT, the box, the notes and
 * browsers as the member may use them, the members and Leave, and on a first
 * visit the welcome whose steps do what they say.
 *
 * The room is read through this page's own line (console-room-wiring.ts). Its
 * back, Escape and Leave close it, and the page goes back to Devices.
 *
 * AND THE ROOM AS THE OWNER'S APP DRAWS IT (owner 2026-12-10, room-canvas.ts):
 * once its sandbox answers one read of its canvas, the room opens as the app
 * (ConsoleRoomApp.tsx, drawn by ConsoleShell in this page's place). A sandbox or
 * relay too old to answer it keeps this member's page, asked again each minute.
 */

type Selection = { readonly kind: 'loading' | 'missing' | 'offline' } | { readonly kind: 'found'; readonly row: MemberRoomRow }
/** A found room: its canvas being asked for, or the member's page drawn (refused, or not asked again yet). */
type Shown = 'probing' | 'member'

/** The member's Room view, for whichever Room this page has open (memberRoomPlace). */
export function ConsoleRoom({ api, store }: Required<MemberRoomSource>): React.JSX.Element | null {
  return <MemberRoomView api={api} store={store} />
}

/** The Room this account is a member of on that sandbox, by this page's line. */
async function readSelection(parts: ConsoleParts, deviceId: string, username: string | null): Promise<Selection> {
  const rows = await consoleRoomOf(parts).api.chatRooms?.()
  if (rows === undefined || !rows.ok) return { kind: 'offline' }
  const row = rows.value.find((one) => one.deviceId.toLowerCase() === deviceId.toLowerCase() && one.role === 'member')
  // The account's own sandbox is a machine of the account, entered as one: never a member's Room.
  if (row === undefined || (username !== null && sameAccount(row.owner, username))) return { kind: 'missing' }
  return { kind: 'found', row }
}

const SAID: Record<Exclude<Selection['kind'], 'found'>, string> = {
  loading: 'Opening the Room…',
  missing: 'This sandbox is not shared with this account.',
  offline: 'The shared sandbox could not be loaded. Reload to try again.'
}

/** Read the selection again on reload or return from auth, under the current account. */
export default function SelectedSandbox({ parts, deviceId, username = null }: { parts: ConsoleParts; deviceId: string; username?: string | null }): React.JSX.Element | null {
  const [selection, setSelection] = useState<Selection>({ kind: 'loading' })
  const [shown, setShown] = useState<Shown>('probing')
  const room = consoleRoomOf(parts)
  useEffect(() => {
    let active = true
    void readSelection(parts, deviceId, username)
      .catch((): Selection => ({ kind: 'offline' }))
      .then((next) => {
        if (active) setSelection(next)
      })
    return () => {
      active = false
    }
  }, [parts, deviceId, username])

  const found = selection.kind === 'found' ? selection.row : null
  // The canvas asked for; answered, the room opens as the app (ConsoleShell draws it, and this page goes).
  // Refused, or refused a moment ago (the room turned the member away), the member's page, and again in a minute.
  useEffect(() => {
    if (found === null) return undefined
    const row = found
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const ask = (): void => {
      if (roomCanvasPlace.held(row.deviceId)) {
        setShown('member')
        timer = setTimeout(ask, ROOM_CANVAS_RETRY_MS)
        return
      }
      void probeRoomCanvas(room.api, row).then((answered) => {
        if (!live) return
        if (answered) return roomCanvasPlace.open(row)
        setShown('member')
        timer = setTimeout(ask, ROOM_CANVAS_RETRY_MS)
      })
    }
    ask()
    return () => {
      live = false
      if (timer !== null) clearTimeout(timer)
    }
  }, [found, room])

  // Open while it shows; its back, Escape or Leave closes it, and that is the way back to Devices.
  const member = shown === 'member' ? found : null
  useEffect(() => {
    if (member === null) return undefined
    memberRoomPlace.open(member)
    let mine = true
    const off = memberRoomPlace.subscribe(() => {
      if (mine && memberRoomPlace.get() === null) parts.runtime.leave()
    })
    return () => {
      mine = false
      off()
      memberRoomPlace.close()
    }
  }, [member, parts])

  if (member !== null) {
    return (
      <div className="cd-room" data-room-device={member.deviceId}>
        <ConsoleRoom api={room.api} store={room.store} />
      </div>
    )
  }
  return (
    <section className="cd-notice cd-room-notice" aria-label="Selected sandbox" aria-current="true">
      <span role="status">{SAID[selection.kind === 'found' ? 'loading' : selection.kind]}</span>
      <button type="button" className="cd-quiet" onClick={() => parts.runtime.leave()} aria-label="Clear sandbox selection">
        ×
      </button>
    </section>
  )
}
