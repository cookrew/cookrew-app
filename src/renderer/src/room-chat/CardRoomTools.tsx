import { useState } from 'react'
import type { ChatRoomNow } from '../../../shared/room-chat'
import { SheetPortal } from './sheet-portal'
import { cookrew } from '../api'
import { guestBridge } from '../guest/guest-bridge'
import { useCardRoom } from './card-room'
import { RoomAvatar } from './RoomLines'
import { RoomShareSheet } from './RoomShareSheet'
import { OwnerRoomWork } from './work/OwnerRoomWork'

/**
 * A SHARED CARD'S HEAD (Room UX v5 §1): the members as initial avatars, a dot
 * on whoever the sandbox saw in the last minute, and SHARE for the owner. On a
 * card that is no room's it draws nothing.
 *
 * SHARE opens the sheet where the account is: the desktop's window holds it, so
 * from inside its guest view of the sandbox the press is reported to the window
 * (shared/machine-guest.ts · `share`), which opens the sheet over everything.
 */

/** The most avatars drawn before a count. */
const AVATARS_MAX = 5

/** What the avatars need: a card's room now, or a row of the rooms read. */
export type MembersOf = Pick<ChatRoomNow, 'owner' | 'members' | 'present'>

export function RoomMembers({ room }: { room: MembersOf }): React.JSX.Element {
  const shown = room.members.slice(0, AVATARS_MAX)
  const more = room.members.length - shown.length
  return (
    <span className="cr-room-members" aria-label={`${room.members.length} in this room`}>
      {shown.map((one) => (
        <RoomAvatar key={one.username} username={one.username} owner={one.username === room.owner} present={room.present.includes(one.username)} />
      ))}
      {more > 0 && <span className="cr-room-more">+{more}</span>}
    </span>
  )
}

/** Where SHARE can open from this page: a sheet here, the window holding this guest, or nowhere. */
export function shareTarget(deviceId: string | null): 'here' | 'window' | null {
  if (deviceId !== null && cookrew().chatShare !== undefined) return 'here'
  return guestBridge() !== null ? 'window' : null
}

export function CardRoomTools({ card }: { card: { readonly id: string; readonly name: string } | null }): React.JSX.Element | null {
  const room = useCardRoom(card)
  const [sheet, setSheet] = useState(false)
  if (room === null) return null
  const target = room.room.role === 'owner' ? shareTarget(room.deviceId) : null
  const share = (): void => {
    if (target === 'window') guestBridge()?.report({ kind: 'share' })
    else if (target === 'here') setSheet(true)
  }
  return (
    <>
      <RoomMembers room={room.room} />
      {/* The shared room's work (gulpill): the same room the members see, where the sandbox offers it. */}
      <OwnerRoomWork cardRoom={room} />
      {target !== null && (
        <button type="button" className="cr-look-toggle cr-look-corner" title="Share this room" onClick={share}>
          SHARE
        </button>
      )}
      {sheet && room.deviceId !== null && (
        <SheetPortal>
          <RoomShareSheet api={cookrew()} deviceId={room.deviceId} onClose={() => setSheet(false)} />
        </SheetPortal>
      )}
    </>
  )
}
