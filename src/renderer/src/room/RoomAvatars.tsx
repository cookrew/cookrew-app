import type { RoomMember } from '../../../shared/rooms'
import { initialsOf } from './room-transport'
import './rooms.css'

/**
 * WHO IS IN A ROOM, AS FACES (redesign 2026-11-30): two letters each, the
 * owner marked, a dot on whoever the sandbox saw in the last minute. The agent
 * has its own mark, never a person's letters. Every name is text.
 */

export const AGENT_MARK = '◆'

export function RoomAvatar({ username, owner = false, present = false, agent = false }: { username: string; owner?: boolean; present?: boolean; agent?: boolean }): React.JSX.Element {
  return (
    <span className="cr-rooms-avatar" data-owner={owner || undefined} data-agent={agent || undefined} data-present={present || undefined} title={agent ? username : `@${username}`} aria-label={agent ? username : `@${username}${present ? ', here' : ''}`}>
      <span aria-hidden="true">{agent ? AGENT_MARK : initialsOf(username)}</span>
    </span>
  )
}

export function RoomAvatars({ members, owner, present = [], max = 6 }: { members: readonly RoomMember[]; owner: string; present?: readonly string[]; max?: number }): React.JSX.Element {
  const shown = members.slice(0, max)
  const more = members.length - shown.length
  return (
    <span className="cr-rooms-avatars" role="group" aria-label="In the room">
      {shown.map((member) => (
        <RoomAvatar key={member.username} username={member.username} owner={member.username === owner} present={present.includes(member.username)} />
      ))}
      {more > 0 && <span className="cr-rooms-more">+{more}</span>}
    </span>
  )
}
