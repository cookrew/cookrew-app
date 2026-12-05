import { initialsOf } from '../../../shared/room-chat'
import './room-chat.css'

/**
 * A ROOM MEMBER'S AVATAR: the bar's account avatar (.cr-acct-avatar) with their
 * initials, and a dot while the sandbox saw them in the last minute. Its own
 * file, so a surface that draws only avatars (the console's welcome) does not
 * bring the CHAT's markdown with it (RoomLines.tsx re-exports it).
 */
export function RoomAvatar({ username, present = false, owner = false }: { username: string; present?: boolean; owner?: boolean }): React.JSX.Element {
  const title = `@${username}${owner ? ' (owner)' : ''}${present ? ' · here now' : ''}`
  return (
    <span className={`cr-acct-avatar cr-acct-claimed cr-room-ava${present ? ' present' : ''}`} title={title} aria-label={title} data-present={present ? '' : undefined}>
      <span className="cr-acct-initials">{initialsOf(username)}</span>
    </span>
  )
}
