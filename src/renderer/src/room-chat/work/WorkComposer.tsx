import { forwardRef, useId } from 'react'
import { ROOM_TEXT_MAX } from '../../../../shared/room'
import type { WorkMessage } from './room-work-model'
import { useWorkScope } from './work-context'

/**
 * THE BOX AT THE FOOT: "Got an idea? Jot it down". Enter records the words as
 * a shared thought in this room (Shift+Enter breaks the line); recording never
 * starts a task. Until then the words are this person's draft alone, and the
 * line under the box says both.
 */
export const WorkComposer = forwardRef<
  HTMLTextAreaElement,
  {
    text: string
    replyTo: WorkMessage | null
    sending: boolean
    disabled: boolean
    placeholder?: string
    onText: (text: string) => void
    onCancelReply: () => void
    onRecord: () => void
  }
>(function WorkComposer(props, ref) {
  const { copy, room } = useWorkScope()
  const empty = props.text.trim() === ''
  const scopeId = useId()
  return (
    <form
      className="gp-composer"
      onSubmit={(event) => {
        event.preventDefault()
        if (!empty && !props.sending && !props.disabled) props.onRecord()
      }}>
      {props.replyTo !== null && (
        <p className="gp-composer-reply">
          <span>
            <span aria-hidden="true">↳ </span>
            {copy.replyTo(props.replyTo.author.username)}: {props.replyTo.text.length > 48 ? `${props.replyTo.text.slice(0, 47)}…` : props.replyTo.text}
          </span>
          <button type="button" className="gp-btn gp-btn-icon" aria-label={copy.cancelReply} onClick={props.onCancelReply}>
            ×
          </button>
        </p>
      )}
      <div className="gp-composer-row">
        <textarea
          ref={ref}
          className="gp-input gp-composer-input"
          rows={1}
          value={props.text}
          maxLength={ROOM_TEXT_MAX}
          placeholder={props.placeholder ?? copy.composer}
          aria-label={copy.composer}
          aria-describedby={scopeId}
          disabled={props.disabled}
          onChange={(event) => props.onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (!empty && !props.sending && !props.disabled) props.onRecord()
          }}
        />
        <button type="submit" className="gp-btn gp-btn-primary gp-composer-send" disabled={empty || props.sending || props.disabled}>
          {props.sending ? copy.sending : copy.composerSend}
        </button>
      </div>
      <p id={scopeId} className="gp-composer-scope">
        <span>
          <span aria-hidden="true">✎ </span>
          {copy.draftScope}
        </span>
        <span>
          <span aria-hidden="true">◎ </span>
          {copy.sharedScope(room.workspace)}
        </span>
      </p>
    </form>
  )
})
