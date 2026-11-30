import { memo, useContext } from 'react'
import type { RoomMessage } from '../../../shared/room'
import { initialsOf } from '../../../shared/room-chat'
import { MarkdownText } from '../MarkdownText'
import { TranscriptFaceContext } from '../transcript-face'
import './room-chat.css'

/**
 * THE ROOM'S LINES IN A CARD'S CHAT (Room UX v5, docs/room-ux/panel-card.html):
 * a member's words are the app's own prompt bubble (.ctx-block-prompt) with who
 * said it on the bubble's small mono line (.ctx-queued-tag) and their initial
 * avatar (.cr-acct-avatar, the bar's account avatar); the agent's words, where
 * no turn holds them (its busy and failure notices, or a member's view that
 * reads no transcript), are its own bubble, as a turn's reply is drawn.
 */

export function RoomAvatar({ username, present = false, owner = false }: { username: string; present?: boolean; owner?: boolean }): React.JSX.Element {
  const title = `@${username}${owner ? ' (owner)' : ''}${present ? ' · here now' : ''}`
  return (
    <span className={`cr-acct-avatar cr-acct-claimed cr-room-ava${present ? ' present' : ''}`} title={title} aria-label={title} data-present={present ? '' : undefined}>
      <span className="cr-acct-initials">{initialsOf(username)}</span>
    </span>
  )
}

/** Who said it, on the bubble: avatar and @name, and `asked` for a member's turn. */
export function RoomTag({ text, username }: { text: string; username?: string }): React.JSX.Element {
  return (
    <span className="ctx-queued-tag cr-room-tag">
      {username !== undefined && <RoomAvatar username={username} />}
      {text}
    </span>
  )
}

export const RoomLine = memo(function RoomLine({ message }: { message: RoomMessage }): React.JSX.Element {
  const face = useContext(TranscriptFaceContext)
  if (message.author.role === 'agent') {
    return (
      <div className="ctx-chat-agent cr-room-agent" data-room-message={message.id}>
        <span className="ctx-chat-face" aria-hidden="true">
          {face}
        </span>
        <div className="ctx-chat-bubble">
          <div className="ctx-block-reply md">
            <MarkdownText source={message.text} />
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="ctx-block-prompt cr-room-line" data-room-message={message.id}>
      <RoomTag text={`@${message.author.username}`} username={message.author.username} />
      {message.text}
    </div>
  )
})

export function RoomLines({ lines }: { lines: readonly RoomMessage[] }): React.JSX.Element | null {
  if (lines.length === 0) return null
  return (
    <>
      {lines.map((one) => (
        <RoomLine key={one.id} message={one} />
      ))}
    </>
  )
}
