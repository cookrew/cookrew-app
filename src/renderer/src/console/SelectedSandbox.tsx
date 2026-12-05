import { useEffect, useState } from 'react'
import { parseRoomViews } from '../../../shared/rooms'
import type { RoomView } from '../../../shared/rooms'
import { APP_PAGE_URL, ROOM_WELCOME_COPY, whoIsHere } from '../../../shared/room-welcome'
import { RoomWelcome } from '../room-chat/RoomWelcome'
import { useRoomWelcome } from '../room-chat/use-room-welcome'
import { SHARED_WORDS } from '../zoom/shared-sandbox'
import type { ConsoleParts } from './console-wiring'

type Selection = { readonly kind: 'loading' | 'missing' | 'offline' } | { readonly kind: 'found'; readonly room: RoomView }

/** The selected sandbox is a room membership, not one of this account's machine keys. */
async function readSelection({ registry, session }: ConsoleParts, deviceId: string): Promise<Selection> {
  const token = await session.fresh()
  if (token === null) return { kind: 'offline' }
  const answer = await registry('GET', '/v2/me/rooms', undefined, { authorization: `Bearer ${token}` })
  if (answer.status === 401) session.refused()
  const rooms = answer.status === 200 ? parseRoomViews(answer.body) : null
  if (rooms === null) return { kind: 'offline' }
  const room = rooms.find((one) => one.deviceId === deviceId)
  return room === undefined ? { kind: 'missing' } : { kind: 'found', room }
}

/**
 * A ROOM'S WELCOME ON THE CONSOLE (shared/room-welcome.ts), the first time this
 * browser selects it: who shared it and who is here. A member's CHAT, notes and
 * browser are drawn by the Cookrew app (room-chat/MemberRoomView.tsx), not this
 * page, so its one step says where they are and links to the app.
 */
export function ConsoleRoomWelcome({ room, username }: { room: RoomView; username: string | null }): React.JSX.Element | null {
  const welcome = useRoomWelcome(room.state === 'ended' ? null : room.id)
  if (!welcome.shown) return null
  return (
    <div className="cd-room-welcome">
      <RoomWelcome
        look="console"
        owner={room.owner}
        workspace={room.workspace}
        here={whoIsHere(room.members, room.owner, username, [])}
        steps={[{ kind: 'app', action: ROOM_WELCOME_COPY.appAction, line: ROOM_WELCOME_COPY.appLine, href: APP_PAGE_URL }]}
        onDismiss={welcome.dismiss}
      />
    </div>
  )
}

/** Read the selection again on reload or return from auth, under the current account. */
export default function SelectedSandbox({ parts, deviceId, username = null }: { parts: ConsoleParts; deviceId: string; username?: string | null }): React.JSX.Element {
  const [selection, setSelection] = useState<Selection>({ kind: 'loading' })
  useEffect(() => {
    let active = true
    void readSelection(parts, deviceId).catch((): Selection => ({ kind: 'offline' })).then((next) => {
      if (active) setSelection(next)
    })
    return () => { active = false }
  }, [parts, deviceId])

  return (
    <>
      <section className="cd-notice" aria-label="Selected sandbox" aria-current="true">
        <span role="status">
          {selection.kind === 'found' ? (
            // Its frame is on the canvas below (ConsoleDeviceCanvas.tsx): this line says whose it is and where it is worked.
            selection.room.state === 'ended' ? (
              <><b>{selection.room.workspace}</b> · {SHARED_WORDS.name(selection.room.account)} · ended</>
            ) : (
              SHARED_WORDS.selected(selection.room.account, selection.room.workspace)
            )
          ) : selection.kind === 'loading' ? 'Finding the shared sandbox…' : selection.kind === 'missing' ? 'This sandbox is not shared with this account.' : 'The shared sandbox could not be loaded. Reload to try again.'}
        </span>
        <button type="button" className="cd-quiet" onClick={() => parts.runtime.leave()} aria-label="Clear sandbox selection">×</button>
      </section>
      {selection.kind === 'found' && <ConsoleRoomWelcome room={selection.room} username={username} />}
    </>
  )
}
